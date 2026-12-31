using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Xunit;
using static WebGis.Tests.TestWebGisHelpers;
using WebGis.Host.Modules.Basemap;

namespace WebGis.Tests;

public sealed partial class WebGisApiTests(WebGisApiFixture fixture) : IClassFixture<WebGisApiFixture>
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    [Fact]
    public async Task Login_RedirectsToDirectLoginPage_AndKeepsOnlyLocalReturnUrls()
    {
        var client = fixture.NewSession().Client;

        var response = await client.GetAsync("/api/v1/auth/login?returnUrl=%2Fapp%2Fmap");
        Assert.Equal(HttpStatusCode.Redirect, response.StatusCode);
        Assert.Equal("/login?returnUrl=%2Fapp%2Fmap", response.Headers.Location?.OriginalString);

        var external = await client.GetAsync("/api/v1/auth/login?returnUrl=https%3A%2F%2Fevil.example%2F");
        Assert.Equal(HttpStatusCode.Redirect, external.StatusCode);
        Assert.Equal("/login?returnUrl=%2Fapp%2Fmap", external.Headers.Location?.OriginalString);
    }

    [Fact]
    public async Task Catalog_Seed_ViewerSeesMapAndFeatures_ButCannotEditOrAdmin()
    {
        var viewer = fixture.NewSession(TestUsers.Viewer);
        var me = await viewer.GetJsonAsync("/api/v1/me");
        Assert.Equal(HttpStatusCode.OK, me.StatusCode);
        Assert.Equal("testviewer", me.Json.GetProperty("username").GetString());
        Assert.True(me.Json.GetProperty("permissions").GetProperty("WebGIS.Map.View").GetBoolean());
        Assert.True(me.Json.GetProperty("permissions").GetProperty("WebGIS.Reports.Run").GetBoolean());
        Assert.False(me.Json.GetProperty("permissions").GetProperty("WebGIS.Equipment.Create").GetBoolean());
        Assert.False(me.Json.GetProperty("permissions").GetProperty("WebGIS.Administration.Layers").GetBoolean());

        var catalog = await viewer.GetJsonAsync("/api/v1/catalog");
        Assert.Equal(HttpStatusCode.OK, catalog.StatusCode);
        var types = catalog.Json.GetProperty("entityTypes").EnumerateArray().ToList();
        Assert.Equal(4, types.Count);
        var tower = types.First(t => t.GetProperty("code").GetString() == "tower");
        Assert.Equal("Point", tower.GetProperty("geometryKind").GetString());
        var fields = tower.GetProperty("schema").GetProperty("fields").EnumerateArray().ToList();
        var material = fields.First(f => f.GetProperty("key").GetString() == "material");
        Assert.Equal(2, material.GetProperty("enumValues").GetArrayLength());
        Assert.Equal(4, catalog.Json.GetProperty("layers").GetArrayLength());
        var transformer = types.First(t => t.GetProperty("code").GetString() == "transformer");
        Assert.Equal("Point", transformer.GetProperty("geometryKind").GetString());
        Assert.Equal(3, transformer.GetProperty("schema").GetProperty("fields").GetArrayLength());
        Assert.Contains(catalog.Json.GetProperty("basemaps").EnumerateArray(), item => item.GetProperty("id").GetGuid() == BasemapFixtureSeeder.FixtureSourceId);
        Assert.Equal(1, catalog.Json.GetProperty("referenceRevision").GetInt64());

        var features = await viewer.GetJsonAsync("/api/v1/features");
        Assert.Equal(HttpStatusCode.OK, features.StatusCode);
        Assert.True(features.Json.GetProperty("features").GetArrayLength() >= 8);
        var towers = features.Json.GetProperty("features").EnumerateArray().Count(f => f.GetProperty("properties").GetProperty("typeCode").GetString() == "tower");
        Assert.True(towers >= 4);
        var t1 = features.Json.GetProperty("features").EnumerateArray().First(f => f.GetProperty("properties").GetProperty("businessCode").GetString() == "T-001");
        Assert.Equal(45.5m, t1.GetProperty("properties").GetProperty("attrs").GetProperty("height_m").GetDecimal());

        var bbox = await viewer.GetJsonAsync("/api/v1/features?bbox=51.345,35.695,51.375,35.715");
        Assert.True(bbox.Json.GetProperty("features").GetArrayLength() >= 1);
        var bboxCodes = bbox.Json.GetProperty("features").EnumerateArray().Select(f => f.GetProperty("properties").GetProperty("businessCode").GetString()).ToList();
        Assert.Contains("S-001", bboxCodes);
        Assert.Contains("T-001", bboxCodes);
        var invalidBbox = await viewer.GetJsonAsync("/api/v1/features?bbox=1,2,3");
        Assert.Equal(HttpStatusCode.BadRequest, invalidBbox.StatusCode);

        Assert.Equal(HttpStatusCode.Forbidden, (await viewer.PostJsonAsync("/api/v1/versions/branches", new { name = "غیرمجاز" })).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await viewer.PostJsonAsync("/api/v1/features", new { branchId = Guid.NewGuid() })).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await viewer.GetJsonAsync("/api/v1/devices")).StatusCode);
    }

    [Fact]
    public async Task Versioning_ValidatesEdits_IsolatesPrivateBranch_AndPostsRevisionAtomically()
    {
        var editor = fixture.NewSession(TestUsers.Editor);
        var manager = fixture.NewSession(TestUsers.Admin);
        var towerId = await editor.TypeIdAsync("tower");

        var branchId = await editor.CreateBranchAsync("نسخه آزمون");
        var featurePath = $"/api/v1/features?branchId={branchId}";
        var before = await editor.GetJsonAsync(featurePath);
        var initialCount = before.Json.GetProperty("features").GetArrayLength();
        var targetRevision = before.Json.GetProperty("referenceRevision").GetInt64();
        Assert.True(initialCount >= 8);

        // invalid geometry / unknown field / out of domain enum / duplicate business code must be rejected at the write boundary.
        var badGeometry = await editor.PostJsonAsync("/api/v1/features", new { branchId, typeId = towerId, businessCode = "T-900", attrs = new { height_m = 30, material = "steel", voltage_kv = 230 }, geometry = Line((51.3, 35.6), (51.4, 35.7)) });
        Assert.Equal(HttpStatusCode.BadRequest, badGeometry.StatusCode);
        var unknownField = await editor.PostJsonAsync("/api/v1/features", new { branchId, typeId = towerId, businessCode = "T-901", attrs = new { height_m = 30, material = "steel", voltage_kv = 230, hacked = "x" }, geometry = Point(51.3, 35.6) });
        Assert.Equal(HttpStatusCode.BadRequest, unknownField.StatusCode);
        Assert.True(unknownField.Json.GetProperty("errors").TryGetProperty("hacked", out _));
        var badEnum = await editor.PostJsonAsync("/api/v1/features", new { branchId, typeId = towerId, businessCode = "T-902", attrs = new { height_m = 30, material = "wood", voltage_kv = 230 }, geometry = Point(51.3, 35.6) });
        Assert.Equal(HttpStatusCode.BadRequest, badEnum.StatusCode);
        var badRange = await editor.PostJsonAsync("/api/v1/features", new { branchId, typeId = towerId, businessCode = "T-903", attrs = new { height_m = 0, material = "steel", voltage_kv = 230 }, geometry = Point(51.3, 35.6) });
        Assert.Equal(HttpStatusCode.BadRequest, badRange.StatusCode);
        var duplicate = await editor.PostJsonAsync("/api/v1/features", new { branchId, typeId = towerId, businessCode = "T-001", attrs = new { height_m = 30, material = "steel", voltage_kv = 230 }, geometry = Point(51.3, 35.6) });
        Assert.Equal(HttpStatusCode.Conflict, duplicate.StatusCode);

        var created = await editor.PostJsonAsync("/api/v1/features", new { branchId, typeId = towerId, businessCode = "T-005", attrs = new { height_m = 38.25m, material = "concrete", voltage_kv = 230 }, geometry = Point(51.42, 35.67) });
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var newId = created.Json.GetProperty("id").GetGuid();
        Assert.True(created.Json.GetProperty("properties").GetProperty("isLocal").GetBoolean());

        var t2Id = before.Json.GetProperty("features").EnumerateArray().First(f => f.GetProperty("properties").GetProperty("businessCode").GetString() == "T-002").GetProperty("id").GetGuid();
        var update = await editor.PutJsonAsync($"/api/v1/features/{t2Id}", new { branchId, businessCode = "T-002", attrs = new { height_m = 50.5m, material = "concrete", voltage_kv = 230 }, geometry = Point(51.401, 35.711) });
        Assert.Equal(HttpStatusCode.OK, update.StatusCode);
        var tempCreate = await editor.PostJsonAsync("/api/v1/features", new { branchId, typeId = towerId, businessCode = "T-006", attrs = new { height_m = 33m, material = "steel", voltage_kv = 230 }, geometry = Point(51.41, 35.68) });
        Assert.Equal(HttpStatusCode.Created, tempCreate.StatusCode);
        var tempId = tempCreate.Json.GetProperty("id").GetGuid();
        var delete = await editor.DeleteJsonAsync($"/api/v1/features/{tempId}?branchId={branchId}");
        Assert.Equal(HttpStatusCode.NoContent, delete.StatusCode);

        var local = await editor.GetJsonAsync(featurePath);
        Assert.Equal(initialCount + 1, local.Json.GetProperty("features").GetArrayLength());
        Assert.Contains(local.Json.GetProperty("features").EnumerateArray(), f => f.GetProperty("properties").GetProperty("businessCode").GetString() == "T-005");
        Assert.DoesNotContain(local.Json.GetProperty("features").EnumerateArray(), f => f.GetProperty("properties").GetProperty("businessCode").GetString() == "T-006");
        // default map is unchanged until post
        var defaultView = await editor.GetJsonAsync("/api/v1/features");
        Assert.Equal(initialCount, defaultView.Json.GetProperty("features").GetArrayLength());
        Assert.DoesNotContain(defaultView.Json.GetProperty("features").EnumerateArray(), f => f.GetProperty("properties").GetProperty("businessCode").GetString() == "T-005");

        // editor lacks Versioning.Post; cannot publish even their own private branch
        var noPost = await editor.PostJsonAsync($"/api/v1/versions/branches/{branchId}/reconcile", new { });
        Assert.Equal(HttpStatusCode.OK, noPost.StatusCode); // reconcile returns a plan
        var planIdForEditor = noPost.Json.GetProperty("planId").GetGuid();
        var deniedPost = await editor.PostJsonAsync($"/api/v1/versions/branches/{branchId}/post", new { planId = planIdForEditor, targetRevision });
        Assert.Equal(HttpStatusCode.Forbidden, deniedPost.StatusCode);

        // A manager's private branch is owned by the manager; use a complete publish flow there.
        var managerBranch = await manager.CreateBranchAsync("نسخه انتشار مدیر");
        var mBefore = await manager.GetJsonAsync($"/api/v1/features?branchId={managerBranch}");
        var managerInitialCount = mBefore.Json.GetProperty("features").GetArrayLength();
        var mT2 = mBefore.Json.GetProperty("features").EnumerateArray().First(f => f.GetProperty("properties").GetProperty("businessCode").GetString() == "T-002").GetProperty("id").GetGuid();
        var mCreate = await manager.PostJsonAsync("/api/v1/features", new { branchId = managerBranch, typeId = towerId, businessCode = "T-005", attrs = new { height_m = 38.25m, material = "concrete", voltage_kv = 230 }, geometry = Point(51.42, 35.67) });
        Assert.Equal(HttpStatusCode.Created, mCreate.StatusCode);
        var mTempCreate = await manager.PostJsonAsync("/api/v1/features", new { branchId = managerBranch, typeId = towerId, businessCode = "T-006", attrs = new { height_m = 33m, material = "steel", voltage_kv = 230 }, geometry = Point(51.41, 35.68) });
        Assert.Equal(HttpStatusCode.Created, mTempCreate.StatusCode);
        var mTempId = mTempCreate.Json.GetProperty("id").GetGuid();
        Assert.Equal(HttpStatusCode.OK, (await manager.PutJsonAsync($"/api/v1/features/{mT2}", new { branchId = managerBranch, businessCode = "T-002", attrs = new { height_m = 50.5m, material = "concrete", voltage_kv = 230 }, geometry = Point(51.401, 35.711) })).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await manager.DeleteJsonAsync($"/api/v1/features/{mTempId}?branchId={managerBranch}")).StatusCode);
        var reconcile = await manager.PostJsonAsync($"/api/v1/versions/branches/{managerBranch}/reconcile", new { });
        Assert.Equal(HttpStatusCode.OK, reconcile.StatusCode);
        Assert.Empty(reconcile.Json.GetProperty("conflicts").EnumerateArray());
        var planId = reconcile.Json.GetProperty("planId").GetGuid();
        var post = await manager.PostJsonAsync($"/api/v1/versions/branches/{managerBranch}/post", new { planId, targetRevision });
        Assert.Equal(HttpStatusCode.OK, post.StatusCode);
        Assert.Equal(targetRevision + 1, post.Json.GetProperty("revision").GetInt64());
        Assert.Contains("towers", post.Json.GetProperty("affectedLayers").EnumerateArray().Select(x => x.GetString()));
        var after = await manager.GetJsonAsync("/api/v1/features");
        Assert.Equal(targetRevision + 1, after.Json.GetProperty("referenceRevision").GetInt64());
        Assert.Equal(managerInitialCount + 1, after.Json.GetProperty("features").GetArrayLength());
        var t2 = after.Json.GetProperty("features").EnumerateArray().First(f => f.GetProperty("properties").GetProperty("businessCode").GetString() == "T-002");
        Assert.Equal(50.5m, t2.GetProperty("properties").GetProperty("attrs").GetProperty("height_m").GetDecimal());
        Assert.Equal(targetRevision + 1, t2.GetProperty("properties").GetProperty("revision").GetInt64());
        Assert.DoesNotContain(after.Json.GetProperty("features").EnumerateArray(), f => f.GetProperty("properties").GetProperty("businessCode").GetString() == "T-006");
        Assert.Contains(after.Json.GetProperty("features").EnumerateArray(), f => f.GetProperty("properties").GetProperty("businessCode").GetString() == "T-005");
        // old plan cannot be replayed
        var replay = await manager.PostJsonAsync($"/api/v1/versions/branches/{managerBranch}/post", new { planId, targetRevision });
        Assert.Equal(HttpStatusCode.Conflict, replay.StatusCode);
        var reference = await manager.GetJsonAsync("/api/v1/versions/reference");
        Assert.Equal(targetRevision + 1, reference.Json.GetProperty("currentRevision").GetInt64());
        Assert.NotEmpty(reference.Json.GetProperty("recentChanges").EnumerateArray());
    }

    [Fact]
    public async Task Reconcile_DetectsThreeWayConflict_AndRespectsLocalChoice()
    {
        var manager = fixture.NewSession(TestUsers.Admin);
        var towerId = await manager.TypeIdAsync("tower");
        var before = await manager.GetJsonAsync("/api/v1/features");
        var t3Id = before.Json.GetProperty("features").EnumerateArray().First(f => f.GetProperty("properties").GetProperty("businessCode").GetString() == "T-003").GetProperty("id").GetGuid();
        var targetRevision = before.Json.GetProperty("referenceRevision").GetInt64();
        var localBranch = await manager.CreateBranchAsync("تعارض محلی");
        var remoteBranch = await manager.CreateBranchAsync("تغییر همزمان مرجع");
        var attrsLocal = new { height_m = 60m, material = "steel", voltage_kv = 230 };
        var attrsRemote = new { height_m = 70m, material = "steel", voltage_kv = 230 };
        var localEdit = await manager.PutJsonAsync($"/api/v1/features/{t3Id}", new { branchId = localBranch, businessCode = "T-003", attrs = attrsLocal, geometry = Point(51.45, 35.72) });
        Assert.Equal(HttpStatusCode.OK, localEdit.StatusCode);
        var remoteEdit = await manager.PutJsonAsync($"/api/v1/features/{t3Id}", new { branchId = remoteBranch, businessCode = "T-003", attrs = attrsRemote, geometry = Point(51.451, 35.721) });
        Assert.Equal(HttpStatusCode.OK, remoteEdit.StatusCode);
        var remoteReconcile = await manager.PostJsonAsync($"/api/v1/versions/branches/{remoteBranch}/reconcile", new { });
        var remotePost = await manager.PostJsonAsync($"/api/v1/versions/branches/{remoteBranch}/post", new { planId = remoteReconcile.Json.GetProperty("planId").GetGuid(), targetRevision });
        Assert.Equal(HttpStatusCode.OK, remotePost.StatusCode);
        var newRevision = remotePost.Json.GetProperty("revision").GetInt64();

        var reconcile = await manager.PostJsonAsync($"/api/v1/versions/branches/{localBranch}/reconcile", new { });
        Assert.Equal(HttpStatusCode.OK, reconcile.StatusCode);
        Assert.Equal(newRevision, reconcile.Json.GetProperty("targetRevision").GetInt64());
        Assert.Equal(JsonValueKind.Null, reconcile.Json.GetProperty("planId").ValueKind);
        var conflict = Assert.Single(reconcile.Json.GetProperty("conflicts").EnumerateArray());
        Assert.Equal(t3Id.ToString(), conflict.GetProperty("objectId").GetString());
        Assert.Equal(70m, conflict.GetProperty("remote").GetProperty("attrs").GetProperty("height_m").GetDecimal());
        Assert.Equal(60m, conflict.GetProperty("local").GetProperty("attrs").GetProperty("height_m").GetDecimal());

        var resolve = await manager.PostJsonAsync($"/api/v1/versions/branches/{localBranch}/resolve", new
        {
            targetRevision = newRevision,
            resolutions = new[] { new { objectId = t3Id, choice = "local" } }
        });
        Assert.Equal(HttpStatusCode.OK, resolve.StatusCode);
        var planId = resolve.Json.GetProperty("planId").GetGuid();
        var post = await manager.PostJsonAsync($"/api/v1/versions/branches/{localBranch}/post", new { planId, targetRevision = newRevision });
        Assert.Equal(HttpStatusCode.OK, post.StatusCode);
        var after = await manager.GetJsonAsync("/api/v1/features");
        var t3 = after.Json.GetProperty("features").EnumerateArray().First(f => f.GetProperty("properties").GetProperty("businessCode").GetString() == "T-003");
        Assert.Equal(60m, t3.GetProperty("properties").GetProperty("attrs").GetProperty("height_m").GetDecimal());
    }

    [Fact]
    public async Task Profiles_SystemCopy_DefaultExclusivity_ContentAndOwnership()
    {
        var viewer = fixture.NewSession(TestUsers.Viewer);
        var manager = fixture.NewSession(TestUsers.Admin);
        var list = await viewer.GetJsonAsync("/api/v1/profiles");
        Assert.Equal(HttpStatusCode.OK, list.StatusCode);
        var system = Assert.Single(list.Json.GetProperty("items").EnumerateArray(), p => p.GetProperty("isSystem").GetBoolean());
        var systemId = system.GetProperty("id").GetGuid();

        Assert.Equal(HttpStatusCode.Forbidden, (await viewer.PutJsonAsync($"/api/v1/profiles/{systemId}/content", new { content = new { hacked = true } })).StatusCode);
        var copy = await viewer.PostJsonAsync("/api/v1/profiles/copy-system", new { makeDefault = true });
        Assert.Equal(HttpStatusCode.Created, copy.StatusCode);
        Assert.Equal("ذخیره شده از پروفایل سیستم", copy.Json.GetProperty("name").GetString());
        Assert.True(copy.Json.GetProperty("isDefault").GetBoolean());
        Assert.False(copy.Json.GetProperty("isSystem").GetBoolean());
        var copyId = copy.Json.GetProperty("id").GetGuid();

        var create = await viewer.PostJsonAsync("/api/v1/profiles", new { name = "پروفایل دوم", description = "آزمون" });
        Assert.Equal(HttpStatusCode.Created, create.StatusCode);
        var secondId = create.Json.GetProperty("id").GetGuid();
        var makeSecondDefault = await viewer.PutJsonAsync($"/api/v1/profiles/{secondId}", new { name = "پروفایل دوم", description = "آزمون", isDefault = true });
        Assert.Equal(HttpStatusCode.OK, makeSecondDefault.StatusCode);
        var afterDefault = await viewer.GetJsonAsync("/api/v1/profiles");
        Assert.False(afterDefault.Json.GetProperty("items").EnumerateArray().First(p => p.GetProperty("id").GetGuid() == copyId).GetProperty("isDefault").GetBoolean());
        Assert.True(afterDefault.Json.GetProperty("items").EnumerateArray().First(p => p.GetProperty("id").GetGuid() == secondId).GetProperty("isDefault").GetBoolean());

        var content = new { version = 1, extent = new[] { 51.3, 35.6, 51.5, 35.8 }, basemapId = Guid.NewGuid(), layerIds = Array.Empty<Guid>() };
        var updatedContent = await viewer.PutJsonAsync($"/api/v1/profiles/{copyId}/content", new { content });
        Assert.Equal(HttpStatusCode.OK, updatedContent.StatusCode);
        Assert.Equal(2, updatedContent.Json.GetProperty("version").GetInt64());
        var copyForEdit = await viewer.PostJsonAsync($"/api/v1/profiles/{copyId}/copy", new { name = "کپی شخصی دوم" });
        Assert.Equal(HttpStatusCode.Created, copyForEdit.StatusCode);
        Assert.Equal("کپی شخصی دوم", copyForEdit.Json.GetProperty("name").GetString());

    }

    [Fact]
    public async Task Profiles_DeleteOwn_ForbidsSystem_AndPermissionsForSystemContent()
    {
        var viewer = fixture.NewSession(TestUsers.Viewer);
        var manager = fixture.NewSession(TestUsers.Admin);
        var list = await viewer.GetJsonAsync("/api/v1/profiles");
        var systemId = list.Json.GetProperty("items").EnumerateArray().First(p => p.GetProperty("isSystem").GetBoolean()).GetProperty("id").GetGuid();
        var created = await viewer.PostJsonAsync("/api/v1/profiles", new { name = "برای حذف" });
        var ownId = created.Json.GetProperty("id").GetGuid();
        var deleteOwn = await viewer.DeleteJsonAsync("/api/v1/profiles"); // no body -> 400; explicit body below
        Assert.Equal(HttpStatusCode.BadRequest, deleteOwn.StatusCode);
        var deleteOwnBody = await viewer.SendAsync(HttpMethod.Delete, "/api/v1/profiles", new { ids = new[] { ownId } });
        Assert.Equal(HttpStatusCode.NoContent, deleteOwnBody.StatusCode);
        var deleteSystem = await viewer.SendAsync(HttpMethod.Delete, "/api/v1/profiles", new { ids = new[] { systemId } });
        Assert.Equal(HttpStatusCode.UnprocessableEntity, deleteSystem.StatusCode);
        var managerContent = await manager.PutJsonAsync($"/api/v1/profiles/{systemId}/content", new { content = new { version = 1, labels = new Dictionary<string, bool>() } });
        Assert.Equal(HttpStatusCode.OK, managerContent.StatusCode);
        Assert.True(managerContent.Json.GetProperty("isSystem").GetBoolean());
    }

    [Fact]
    public async Task Profiles_CreateWithContentAndDefault_IsPrivatePerUser_AndKeepsPersonalSymbology()
    {
        var viewer = fixture.NewSession(TestUsers.Viewer);
        var other = fixture.NewSession(TestUsers.Temp);
        var mark = Guid.NewGuid().ToString("N");
        var content = new
        {
            version = 1, center = new[] { 51.4, 35.7 }, zoom = 9, basemapId = (Guid?)null,
            visibility = new Dictionary<string, bool>(),
            style = new Dictionary<string, object> { ["layer-1"] = new { color = "#ff0000", radius = 9, markerShape = "star" } }
        };

        var created = await viewer.PostJsonAsync("/api/v1/profiles", new { name = $"نقشه شخصی {mark}", content, isDefault = true });
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        Assert.True(created.Json.GetProperty("isDefault").GetBoolean());
        var id = created.Json.GetProperty("id").GetGuid();
        var savedStyle = created.Json.GetProperty("content").GetProperty("style").GetProperty("layer-1");
        Assert.Equal("#ff0000", savedStyle.GetProperty("color").GetString());
        Assert.Equal(9, savedStyle.GetProperty("radius").GetInt32());
        Assert.Equal("star", savedStyle.GetProperty("markerShape").GetString());

        // A newly saved default replaces the previous personal default of the same owner.
        var second = await viewer.PostJsonAsync("/api/v1/profiles", new { name = $"نقشه شخصی دوم {mark}", content = new { version = 1, style = new Dictionary<string, object>() }, isDefault = true });
        Assert.Equal(HttpStatusCode.Created, second.StatusCode);
        var secondId = second.Json.GetProperty("id").GetGuid();
        var ownItems = (await viewer.GetJsonAsync("/api/v1/profiles")).Json.GetProperty("items").EnumerateArray().ToList();
        Assert.False(ownItems.First(p => p.GetProperty("id").GetGuid() == id).GetProperty("isDefault").GetBoolean());
        Assert.True(ownItems.First(p => p.GetProperty("id").GetGuid() == secondId).GetProperty("isDefault").GetBoolean());
        Assert.Equal(1, ownItems.Count(p => p.GetProperty("isOwner").GetBoolean() && !p.GetProperty("isSystem").GetBoolean() && p.GetProperty("isDefault").GetBoolean()));

        // Another user only sees own maps + the system map and cannot read or edit this user's map.
        var otherItems = (await other.GetJsonAsync("/api/v1/profiles")).Json.GetProperty("items").EnumerateArray().ToList();
        Assert.DoesNotContain(otherItems, p => p.GetProperty("id").GetGuid() == id || p.GetProperty("id").GetGuid() == secondId);
        Assert.All(otherItems, p => Assert.True(p.GetProperty("isSystem").GetBoolean() || p.GetProperty("isOwner").GetBoolean()));
        Assert.Equal(HttpStatusCode.NotFound, (await other.GetJsonAsync($"/api/v1/profiles/{id}")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await other.PutJsonAsync($"/api/v1/profiles/{id}/content", new { content = new { hacked = true } })).StatusCode);

        Assert.Equal(HttpStatusCode.BadRequest, (await viewer.PostJsonAsync("/api/v1/profiles", new { name = $"بد {mark}", content = new { style = "not-an-object" } })).StatusCode);
    }

    [Fact]
    public async Task Reports_Dashboards_DisplayLink_NoStore_AndAdminCatalog()
    {
        var viewer = fixture.NewSession(TestUsers.Viewer);
        var manager = fixture.NewSession(TestUsers.Admin);
        var reports = await viewer.GetJsonAsync("/api/v1/reports");
        Assert.Equal(HttpStatusCode.OK, reports.StatusCode);
        Assert.Contains(reports.Json.GetProperty("items").EnumerateArray(), r => r.GetProperty("code").GetString() == "overall");
        var overall = await viewer.PostJsonAsync("/api/v1/reports/overall/execute", new { parameters = new { } });
        Assert.Equal(HttpStatusCode.OK, overall.StatusCode);
        Assert.True(overall.Json.GetProperty("rows").EnumerateArray().Any(r => r.GetProperty("operator").GetString() == "تعداد تجهیزات" && r.GetProperty("layerName").GetString() == "دکل انتقال" && r.GetProperty("value").GetInt32() >= 4));
        var layer = await viewer.PostJsonAsync("/api/v1/reports/layer/execute", new { parameters = new { entityTypeCode = "tower", fieldKey = "voltage_kv" } });
        Assert.Equal(HttpStatusCode.OK, layer.StatusCode);
        Assert.Contains(layer.Json.GetProperty("rows").EnumerateArray(), r => r.GetProperty("value").GetString() == "230" && r.GetProperty("count").GetInt32() >= 4);
        Assert.Equal(HttpStatusCode.BadRequest, (await viewer.PostJsonAsync("/api/v1/reports/layer/execute", new { parameters = new { entityTypeCode = "tower" } })).StatusCode);

        Assert.Equal(HttpStatusCode.Forbidden, (await viewer.PostJsonAsync("/api/v1/admin/dashboard-categories", new { key = "x", title = "x" })).StatusCode);
        var category = await manager.PostJsonAsync("/api/v1/admin/dashboard-categories", new { key = "overview", title = "مرور کلی", sortOrder = 1, isActive = true });
        Assert.Equal(HttpStatusCode.Created, category.StatusCode);
        var categoryId = category.Json.GetProperty("id").GetGuid();
        var dupCategory = await manager.PostJsonAsync("/api/v1/admin/dashboard-categories", new { key = "overview", title = "تکراری" });
        Assert.Equal(HttpStatusCode.Conflict, dupCategory.StatusCode);
        var dashboard = await manager.PostJsonAsync("/api/v1/admin/dashboards", new
        {
            categoryId, key = "load-overview", title = "نمای بار شبکه", description = "آزمون", biDashboardId = "101", sortOrder = 1, isActive = true,
            showManualDateFilter = true, refreshSeconds = 60
        });
        Assert.Equal(HttpStatusCode.Created, dashboard.StatusCode);
        var catalogs = await viewer.GetJsonAsync("/api/v1/dashboards");
        Assert.Equal(HttpStatusCode.OK, catalogs.StatusCode);
        var cats = catalogs.Json.GetProperty("categories").EnumerateArray().ToList();
        Assert.Contains(cats, c => c.GetProperty("key").GetString() == "overview" && c.GetProperty("dashboards").EnumerateArray().Any(d => d.GetProperty("key").GetString() == "load-overview"));

        var link = await viewer.PostJsonAsync("/api/v1/dashboards/load-overview/display-link", new { });
        Assert.Equal(HttpStatusCode.OK, link.StatusCode);
        var url = link.Json.GetProperty("url").GetString()!;
        Assert.StartsWith("/api/v1/dashboards/embed?token=", url);
        var raw = fixture.Factory.CreateClient();
        var embedResponse = await raw.GetAsync(url);
        Assert.Equal(HttpStatusCode.OK, embedResponse.StatusCode);
        Assert.Contains("no-store", embedResponse.Headers.CacheControl?.ToString() ?? "");
        Assert.Contains("نمای بار شبکه", await embedResponse.Content.ReadAsStringAsync());
        var tampered = await raw.GetAsync(url[..^2] + "xx");
        Assert.Equal(HttpStatusCode.Forbidden, tampered.StatusCode);
    }

    [Fact]
    public async Task Devices_CredentialShownOnce_NotInList_UpdatePreservesSecret_AndDelete()
    {
        var viewer = fixture.NewSession(TestUsers.Viewer);
        var manager = fixture.NewSession(TestUsers.Admin);
        Assert.Equal(HttpStatusCode.Forbidden, (await viewer.GetJsonAsync("/api/v1/devices")).StatusCode);
        var created = await manager.PostJsonAsync("/api/v1/devices", new { name = "تبلت میدانی ۱", username = "field01", hardwareId = "HW-001" });
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var id = created.Json.GetProperty("device").GetProperty("id").GetGuid();
        var token = created.Json.GetProperty("credentialToken").GetString();
        Assert.False(string.IsNullOrWhiteSpace(token));
        var duplicate = await manager.PostJsonAsync("/api/v1/devices", new { name = "تکراری", username = "field02", hardwareId = "HW-001" });
        Assert.Equal(HttpStatusCode.Conflict, duplicate.StatusCode);
        var list = await manager.GetJsonAsync("/api/v1/devices");
        var item = Assert.Single(list.Json.GetProperty("items").EnumerateArray());
        Assert.Equal("HW-001", item.GetProperty("hardwareId").GetString());
        Assert.False(item.TryGetProperty("credentialToken", out _));
        Assert.False(item.TryGetProperty("credentialHash", out _));
        var lookup = await manager.GetJsonAsync("/api/v1/devices/by-hardware/HW-001");
        Assert.Equal(HttpStatusCode.OK, lookup.StatusCode);
        Assert.Equal("stored-hash-only", lookup.Json.GetProperty("credentialReference").GetString());
        var update = await manager.PutJsonAsync($"/api/v1/devices/{id}", new { name = "تبلت میدانی ۱-الف", hardwareId = "HW-001" });
        Assert.Equal(HttpStatusCode.OK, update.StatusCode);
        Assert.Equal("تبلت میدانی ۱-الف", update.Json.GetProperty("device").GetProperty("name").GetString());
        Assert.Equal(JsonValueKind.Null, update.Json.GetProperty("credentialToken").ValueKind);
        var rotate = await manager.PutJsonAsync($"/api/v1/devices/{id}", new { credentialToken = "new-secret-token" });
        Assert.Equal(HttpStatusCode.OK, rotate.StatusCode);
        Assert.Equal("new-secret-token", rotate.Json.GetProperty("credentialToken").GetString());
        Assert.Equal(HttpStatusCode.NoContent, (await manager.DeleteJsonAsync($"/api/v1/devices/{id}")).StatusCode);
        Assert.Empty((await manager.GetJsonAsync("/api/v1/devices")).Json.GetProperty("items").EnumerateArray());
    }

    [Fact]
    public async Task Integration_Webhook_RequiresValidSignature_AndRevokesSession()
    {
        var temp = fixture.NewSession(TestUsers.Temp);
        Assert.Equal(HttpStatusCode.OK, (await temp.GetJsonAsync("/api/v1/me")).StatusCode);
        var client = fixture.Factory.CreateClient();
        var eventId = Guid.NewGuid();
        var envelope = JsonSerializer.Serialize(new
        {
            eventId, type = "SessionRevoked", occurredAtUtc = DateTime.UtcNow,
            payload = new { sessionId = TestUsers.Temp.Sid, reason = "AdminTerminated", occurredAtUtc = DateTime.UtcNow }
        }, JsonOptions);
        using var bad = new HttpRequestMessage(HttpMethod.Post, "/api/v1/integration/events") { Content = new StringContent(envelope, Encoding.UTF8, "application/json") };
        bad.Headers.Add("X-Uams-Signature", "not-a-valid-signature");
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.SendAsync(bad)).StatusCode);
        using var hmac = new HMACSHA256(Encoding.UTF8.GetBytes(WebGisApiFixture.OutboxSecret));
        var signature = Convert.ToHexString(hmac.ComputeHash(Encoding.UTF8.GetBytes(envelope)));
        using var good = new HttpRequestMessage(HttpMethod.Post, "/api/v1/integration/events") { Content = new StringContent(envelope, Encoding.UTF8, "application/json") };
        good.Headers.Add("X-Uams-Signature", signature);
        var accepted = await client.SendAsync(good);
        Assert.Equal(HttpStatusCode.Accepted, accepted.StatusCode);
        var denied = await temp.GetJsonAsync("/api/v1/me");
        Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
    }

    [Fact]
    public async Task Templates_And_BatchInsert_ApplyDefaults_ValidateAndRollbackAtomically()
    {
        var editor = fixture.NewSession(TestUsers.Editor);
        var manager = fixture.NewSession(TestUsers.Admin);
        var viewer = fixture.NewSession(TestUsers.Viewer);
        var towerId = await editor.TypeIdAsync("tower");
        var lineId = await editor.TypeIdAsync("line");
        var branchId = await editor.CreateBranchAsync("درج گروهی آزمون");
        var baseline = (await editor.GetJsonAsync($"/api/v1/features?branchId={branchId}")).Json.GetProperty("features").GetArrayLength();

        Assert.Equal(HttpStatusCode.Forbidden, (await viewer.GetJsonAsync($"/api/v1/templates?typeId={towerId}")).StatusCode);
        var templates = await editor.GetJsonAsync($"/api/v1/templates?typeId={towerId}");
        Assert.Equal(HttpStatusCode.OK, templates.StatusCode);
        var towerTemplates = templates.Json.GetProperty("items").EnumerateArray().ToList();
        Assert.True(towerTemplates.Count >= 2);
        var steelTemplate = towerTemplates.First(t => t.GetProperty("name").GetString()!.Contains("فولادی"));
        var steelTemplateId = steelTemplate.GetProperty("id").GetGuid();
        Assert.Equal("steel", steelTemplate.GetProperty("defaults").GetProperty("material").GetString());
        var lineTemplate = (await editor.GetJsonAsync($"/api/v1/templates?typeId={lineId}")).Json.GetProperty("items").EnumerateArray().First();
        var lineTemplateId = lineTemplate.GetProperty("id").GetGuid();

        // Editor may execute templates but cannot manage them.
        var deniedCreate = await editor.PostJsonAsync("/api/v1/templates", new { typeId = towerId, name = "غیرمجاز", defaults = new { material = "steel" } });
        Assert.Equal(HttpStatusCode.Forbidden, deniedCreate.StatusCode);
        var createdTemplate = await manager.PostJsonAsync("/api/v1/templates", new
        {
            typeId = towerId, name = "قالب آزمون بتنی", description = "قالب ایجادشده در آزمون", defaults = new { height_m = 39m, material = "concrete", voltage_kv = 230 }, isActive = true
        });
        Assert.Equal(HttpStatusCode.Created, createdTemplate.StatusCode);
        var createdTemplateId = createdTemplate.Json.GetProperty("id").GetGuid();
        var invalidTemplate = await manager.PostJsonAsync("/api/v1/templates", new { typeId = towerId, name = "نامعتبر", defaults = new { material = "wood" } });
        Assert.Equal(HttpStatusCode.BadRequest, invalidTemplate.StatusCode);

        var batch = await editor.PostJsonAsync("/api/v1/features/batch", new
        {
            branchId, typeId = towerId, templateId = steelTemplateId,
            items = new object[]
            {
                new { businessCode = "B-001", attrs = new { height_m = 55.5m }, geometry = Point(51.365, 35.695) },
                new { businessCode = "B-002", attrs = new { }, geometry = Point(51.37, 35.696) }
            }
        });
        Assert.Equal(HttpStatusCode.Created, batch.StatusCode);
        Assert.Equal(2, batch.Json.GetProperty("count").GetInt32());
        var created = batch.Json.GetProperty("items").EnumerateArray().ToList();
        var b1 = created.First(i => i.GetProperty("properties").GetProperty("businessCode").GetString() == "B-001");
        var b2 = created.First(i => i.GetProperty("properties").GetProperty("businessCode").GetString() == "B-002");
        Assert.Equal(55.5m, b1.GetProperty("properties").GetProperty("attrs").GetProperty("height_m").GetDecimal());
        Assert.Equal("steel", b1.GetProperty("properties").GetProperty("attrs").GetProperty("material").GetString());
        Assert.Equal(230, b1.GetProperty("properties").GetProperty("attrs").GetProperty("voltage_kv").GetInt32());
        Assert.Equal(45m, b2.GetProperty("properties").GetProperty("attrs").GetProperty("height_m").GetDecimal());
        Assert.Equal("steel", b2.GetProperty("properties").GetProperty("attrs").GetProperty("material").GetString());
        var afterBatch = await editor.GetJsonAsync($"/api/v1/features?branchId={branchId}");
        Assert.Equal(baseline + 2, afterBatch.Json.GetProperty("features").GetArrayLength());

        // Explicit item attributes override the template; a custom manager-created template works too.
        var customBatch = await editor.PostJsonAsync("/api/v1/features/batch", new
        {
            branchId, typeId = towerId, templateId = createdTemplateId,
            items = new object[]
            {
                new { businessCode = "B-003", attrs = new { height_m = 41m }, geometry = Point(51.375, 35.697) },
                new { businessCode = "B-004", attrs = new { }, geometry = Point(51.38, 35.698) }
            }
        });
        Assert.Equal(HttpStatusCode.Created, customBatch.StatusCode);
        var b3 = customBatch.Json.GetProperty("items").EnumerateArray().First(i => i.GetProperty("properties").GetProperty("businessCode").GetString() == "B-003");
        var b4 = customBatch.Json.GetProperty("items").EnumerateArray().First(i => i.GetProperty("properties").GetProperty("businessCode").GetString() == "B-004");
        Assert.Equal("concrete", b3.GetProperty("properties").GetProperty("attrs").GetProperty("material").GetString());
        Assert.Equal(41m, b3.GetProperty("properties").GetProperty("attrs").GetProperty("height_m").GetDecimal());
        Assert.Equal(39m, b4.GetProperty("properties").GetProperty("attrs").GetProperty("height_m").GetDecimal());

        var beforeInvalid = (await editor.GetJsonAsync($"/api/v1/features?branchId={branchId}")).Json.GetProperty("features").GetArrayLength();
        // One bad row must roll back the whole batch.
        var badAttrs = await editor.PostJsonAsync("/api/v1/features/batch", new
        {
            branchId, typeId = towerId, templateId = steelTemplateId,
            items = new object[]
            {
                new { businessCode = "B-900", attrs = new { }, geometry = Point(51.39, 35.69) },
                new { businessCode = "B-901", attrs = new { hacked = "x" }, geometry = Point(51.395, 35.69) }
            }
        });
        Assert.Equal(HttpStatusCode.BadRequest, badAttrs.StatusCode);
        Assert.True(badAttrs.Json.GetProperty("errors").TryGetProperty("items[1].hacked", out _));
        var duplicateCodes = await editor.PostJsonAsync("/api/v1/features/batch", new
        {
            branchId, typeId = towerId, templateId = steelTemplateId,
            items = new object[]
            {
                new { businessCode = "B-902", attrs = new { }, geometry = Point(51.39, 35.69) },
                new { businessCode = "B-902", attrs = new { }, geometry = Point(51.395, 35.69) }
            }
        });
        Assert.Equal(HttpStatusCode.Conflict, duplicateCodes.StatusCode);
        var mismatch = await editor.PostJsonAsync("/api/v1/features/batch", new
        {
            branchId, typeId = towerId, templateId = lineTemplateId,
            items = new object[] { new { businessCode = "B-903", attrs = new { }, geometry = Point(51.39, 35.69) } }
        });
        Assert.Equal(HttpStatusCode.UnprocessableEntity, mismatch.StatusCode);
        var afterInvalid = (await editor.GetJsonAsync($"/api/v1/features?branchId={branchId}")).Json.GetProperty("features").GetArrayLength();
        Assert.Equal(beforeInvalid, afterInvalid);

        // Single create through the same template path.
        var single = await editor.PostJsonAsync("/api/v1/features", new
        {
            branchId, typeId = towerId, businessCode = "B-905", templateId = steelTemplateId, attrs = new { voltage_kv = 400 }, geometry = Point(51.40, 35.69)
        });
        Assert.Equal(HttpStatusCode.Created, single.StatusCode);
        Assert.Equal("steel", single.Json.GetProperty("properties").GetProperty("attrs").GetProperty("material").GetString());
        Assert.Equal(400, single.Json.GetProperty("properties").GetProperty("attrs").GetProperty("voltage_kv").GetInt32());
        Assert.Equal(45m, single.Json.GetProperty("properties").GetProperty("attrs").GetProperty("height_m").GetDecimal());
    }

    [Fact]
    public async Task Areas_AreUpstreamOfEquipment_And_HideInaccessibleEquipmentFromEveryReadAndWrite()
    {
        var admin = fixture.NewSession(TestUsers.Admin);
        var limited = fixture.NewSession(TestUsers.Limited);
        var allAreas = (await admin.GetJsonAsync("/api/v1/areas")).Json.GetProperty("items").EnumerateArray().ToList();
        Assert.Equal(3, allAreas.Count);
        var areaCentral = allAreas.First(a => a.GetProperty("code").GetString() == "AM-01");
        var areaEast = allAreas.First(a => a.GetProperty("code").GetString() == "AM-02");
        var areaWest = allAreas.First(a => a.GetProperty("code").GetString() == "AM-03");
        var centralId = areaCentral.GetProperty("id").GetGuid();
        var eastId = areaEast.GetProperty("id").GetGuid();
        var westId = areaWest.GetProperty("id").GetGuid();

        var limitedAreas = (await limited.GetJsonAsync("/api/v1/areas")).Json.GetProperty("items").EnumerateArray().ToList();
        var onlyArea = Assert.Single(limitedAreas);
        Assert.Equal("AM-01", onlyArea.GetProperty("code").GetString());
        Assert.Equal(HttpStatusCode.Forbidden, (await limited.GetJsonAsync("/api/v1/admin/areas")).StatusCode);
        Assert.Equal(3, (await admin.GetJsonAsync("/api/v1/admin/areas")).Json.GetProperty("items").GetArrayLength());

        // Admin sees all three areas; the limited editor only sees equipment assigned to AM-01.
        var allFeatures = (await admin.GetJsonAsync("/api/v1/features")).Json.GetProperty("features").EnumerateArray().ToList();
        Assert.Equal(3, allFeatures.Select(f => f.GetProperty("properties").GetProperty("areaCode").GetString()).Distinct().Count());
        var limitedView = await limited.GetJsonAsync("/api/v1/features");
        Assert.Equal(HttpStatusCode.OK, limitedView.StatusCode);
        var visible = limitedView.Json.GetProperty("features").EnumerateArray().ToList();
        var visibleCodes = visible.Select(f => f.GetProperty("properties").GetProperty("businessCode").GetString()).ToHashSet();
        Assert.Contains("T-002", visibleCodes);
        Assert.Contains("T-003", visibleCodes);
        Assert.Contains("L-002", visibleCodes);
        foreach (var hidden in new[] { "T-001", "T-004", "S-001", "L-001", "L-003" })
            Assert.DoesNotContain(hidden, visibleCodes);
        Assert.All(visible, f => Assert.Equal(centralId, f.GetProperty("properties").GetProperty("areaId").GetGuid()));
        Assert.True(visible.Count < allFeatures.Count);

        Guid IdOf(List<JsonElement> features, string code) => features.First(f => f.GetProperty("properties").GetProperty("businessCode").GetString() == code).GetProperty("id").GetGuid();
        var t1 = IdOf(allFeatures, "T-001");
        var t2 = IdOf(allFeatures, "T-002");
        var t4 = IdOf(allFeatures, "T-004");
        var s1 = IdOf(allFeatures, "S-001");
        Assert.Equal(HttpStatusCode.NotFound, (await limited.GetJsonAsync($"/api/v1/features/{t1}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await limited.GetJsonAsync($"/api/v1/features/{s1}")).StatusCode);
        var centralFeature = await limited.GetJsonAsync($"/api/v1/features/{t2}");
        Assert.Equal(HttpStatusCode.OK, centralFeature.StatusCode);
        Assert.Equal("AM-01", centralFeature.Json.GetProperty("properties").GetProperty("areaCode").GetString());
        // Bbox filter must not bypass area scoping.
        var bbox = await limited.GetJsonAsync("/api/v1/features?bbox=51.30,35.65,51.55,35.78");
        Assert.DoesNotContain(bbox.Json.GetProperty("features").EnumerateArray(), f => f.GetProperty("properties").GetProperty("businessCode").GetString() is "T-001" or "T-004" or "S-001");

        // Reports must aggregate only accessible areas.
        var adminOverall = await admin.PostJsonAsync("/api/v1/reports/overall/execute", new { parameters = new { } });
        var limitedOverall = await limited.PostJsonAsync("/api/v1/reports/overall/execute", new { parameters = new { } });
        Assert.Equal(HttpStatusCode.OK, limitedOverall.StatusCode);
        var adminRows = adminOverall.Json.GetProperty("rows").EnumerateArray().ToList();
        var limitedRows = limitedOverall.Json.GetProperty("rows").EnumerateArray().ToList();
        int CountLayer(List<JsonElement> rows, string layerName) => rows.First(r => r.GetProperty("layerName").GetString() == layerName && r.GetProperty("operator").GetString() == "تعداد تجهیزات").GetProperty("value").GetInt32();
        Assert.True(CountLayer(limitedRows, "پست انتقال") < CountLayer(adminRows, "پست انتقال"));
        int CountTowers(List<JsonElement> rows) => rows.First(r => r.GetProperty("layerName").GetString() == "دکل انتقال" && r.GetProperty("operator").GetString() == "تعداد تجهیزات").GetProperty("value").GetInt32();
        Assert.True(CountTowers(limitedRows) < CountTowers(adminRows));
        var limitedLayer = await limited.PostJsonAsync("/api/v1/reports/layer/execute", new { parameters = new { entityTypeCode = "tower", fieldKey = "voltage_kv" } });
        var limitedLayerCount = limitedLayer.Json.GetProperty("rows").EnumerateArray().Sum(r => r.GetProperty("count").GetInt32());
        var adminLayer = await admin.PostJsonAsync("/api/v1/reports/layer/execute", new { parameters = new { entityTypeCode = "tower", fieldKey = "voltage_kv" } });
        var adminLayerCount = adminLayer.Json.GetProperty("rows").EnumerateArray().Sum(r => r.GetProperty("count").GetInt32());
        Assert.True(limitedLayerCount < adminLayerCount);

        // Writes: the limited editor cannot create/update/delete equipment in a hidden امور, while an accessible area succeeds.
        var branchId = await limited.CreateBranchAsync("محدوده مجاز");
        var forbiddenCreate = await limited.PostJsonAsync("/api/v1/features", new { branchId, typeId = await limited.TypeIdAsync("tower"), areaId = eastId, businessCode = "AR-900", attrs = new { height_m = 30, material = "steel", voltage_kv = 230 }, geometry = Point(51.5, 35.7) });
        Assert.Equal(HttpStatusCode.Forbidden, forbiddenCreate.StatusCode);
        Assert.Equal("area_forbidden", forbiddenCreate.Json.GetProperty("code").GetString());
        var allowedCreate = await limited.PostJsonAsync("/api/v1/features", new { branchId, typeId = await limited.TypeIdAsync("tower"), areaId = centralId, businessCode = "AR-001", attrs = new { height_m = 30, material = "steel", voltage_kv = 230 }, geometry = Point(51.42, 35.72) });
        Assert.Equal(HttpStatusCode.Created, allowedCreate.StatusCode);
        Assert.Equal(centralId, allowedCreate.Json.GetProperty("properties").GetProperty("areaId").GetGuid());
        Assert.Equal("AM-01", allowedCreate.Json.GetProperty("properties").GetProperty("areaCode").GetString());
        var defaultAreaCreate = await limited.PostJsonAsync("/api/v1/features", new { branchId, typeId = await limited.TypeIdAsync("tower"), businessCode = "AR-002", attrs = new { height_m = 31, material = "steel", voltage_kv = 230 }, geometry = Point(51.43, 35.72) });
        Assert.Equal(HttpStatusCode.Created, defaultAreaCreate.StatusCode);
        Assert.Equal(centralId, defaultAreaCreate.Json.GetProperty("properties").GetProperty("areaId").GetGuid());
        var branchView = await limited.GetJsonAsync($"/api/v1/features?branchId={branchId}");
        Assert.All(branchView.Json.GetProperty("features").EnumerateArray(), f => Assert.Equal(centralId, f.GetProperty("properties").GetProperty("areaId").GetGuid()));
        Assert.DoesNotContain(branchView.Json.GetProperty("features").EnumerateArray(), f => f.GetProperty("properties").GetProperty("businessCode").GetString() is "T-001" or "T-004" or "S-001" or "L-001" or "L-003");
        var forbiddenUpdate = await limited.PutJsonAsync($"/api/v1/features/{t1}", new { branchId, businessCode = "T-001", areaId = westId, attrs = new { height_m = 50, material = "steel", voltage_kv = 230 }, geometry = Point(51.35, 35.70) });
        Assert.Equal(HttpStatusCode.NotFound, forbiddenUpdate.StatusCode);
        var forbiddenDelete = await limited.DeleteJsonAsync($"/api/v1/features/{t4}?branchId={branchId}");
        Assert.Equal(HttpStatusCode.NotFound, forbiddenDelete.StatusCode);
        // Moving an accessible feature to another امور also requires access to the target area.
        var t2Update = await limited.PutJsonAsync($"/api/v1/features/{t2}", new { branchId, businessCode = "T-002", areaId = westId, attrs = new { height_m = 42, material = "concrete", voltage_kv = 230 }, geometry = Point(51.40, 35.71) });
        Assert.Equal(HttpStatusCode.Forbidden, t2Update.StatusCode);
    }

    [Fact]
    public async Task LayerGroups_FormATree_AndGuardCyclesAndNonEmptyDeletion()
    {
        var manager = fixture.NewSession(TestUsers.Admin);
        var catalog = (await manager.GetJsonAsync("/api/v1/catalog")).Json;
        var groups = catalog.GetProperty("layerGroups").EnumerateArray().ToList();
        Assert.Equal(2, groups.Count);
        var lineGroup = groups.First(g => g.GetProperty("code").GetString() == "line-equipment");
        var substationGroup = groups.First(g => g.GetProperty("code").GetString() == "substation-equipment");
        Assert.Equal("تجهیزات خط", lineGroup.GetProperty("title").GetString());
        Assert.Equal("تجهیزات پست", substationGroup.GetProperty("title").GetString());
        var lineGroupId = lineGroup.GetProperty("id").GetGuid();
        var substationGroupId = substationGroup.GetProperty("id").GetGuid();
        var layers = catalog.GetProperty("layers").EnumerateArray().ToList();
        var towers = layers.First(l => l.GetProperty("code").GetString() == "towers");
        var lines = layers.First(l => l.GetProperty("code").GetString() == "lines");
        var substations = layers.First(l => l.GetProperty("code").GetString() == "substations");
        Assert.Equal(lineGroupId, towers.GetProperty("groupId").GetGuid());
        Assert.Equal(lineGroupId, lines.GetProperty("groupId").GetGuid());
        Assert.Equal(substationGroupId, substations.GetProperty("groupId").GetGuid());

        var created = await manager.PostJsonAsync("/api/v1/admin/layer-groups", new { code = "tower_equipment", title = "تجهیزات دکل", parentGroupId = lineGroupId, sortOrder = 1 });
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var nestedId = created.Json.GetProperty("id").GetGuid();
        // Adding a cycle must be rejected.
        var cycle = await manager.PutJsonAsync($"/api/v1/admin/layer-groups/{lineGroupId}", new { code = "line-equipment", title = "تجهیزات خط", parentGroupId = nestedId, sortOrder = 1 });
        Assert.Equal(HttpStatusCode.UnprocessableEntity, cycle.StatusCode);
        var nonEmptyDelete = await manager.DeleteJsonAsync($"/api/v1/admin/layer-groups/{lineGroupId}");
        Assert.Equal(HttpStatusCode.Conflict, nonEmptyDelete.StatusCode);

        // Move an existing layer under the nested group and verify the tree data returned by the catalog.
        var towersId = towers.GetProperty("id").GetGuid();
        var move = await manager.PutJsonAsync($"/api/v1/admin/layers/{towersId}/group", new { groupId = nestedId });
        Assert.Equal(HttpStatusCode.OK, move.StatusCode);
        var movedCatalog = (await manager.GetJsonAsync("/api/v1/catalog")).Json;
        Assert.Equal(nestedId, movedCatalog.GetProperty("layers").EnumerateArray().First(l => l.GetProperty("code").GetString() == "towers").GetProperty("groupId").GetGuid());
        var nested = movedCatalog.GetProperty("layerGroups").EnumerateArray().First(g => g.GetProperty("id").GetGuid() == nestedId);
        Assert.Equal(lineGroupId, nested.GetProperty("parentGroupId").GetGuid());
        Assert.Equal(HttpStatusCode.Conflict, (await manager.DeleteJsonAsync($"/api/v1/admin/layer-groups/{nestedId}")).StatusCode);

        // Move back and clean up the test group.
        Assert.Equal(HttpStatusCode.OK, (await manager.PutJsonAsync($"/api/v1/admin/layers/{towersId}/group", new { groupId = lineGroupId })).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await manager.DeleteJsonAsync($"/api/v1/admin/layer-groups/{nestedId}")).StatusCode);
        var restored = (await manager.GetJsonAsync("/api/v1/catalog")).Json;
        Assert.Equal(lineGroupId, restored.GetProperty("layers").EnumerateArray().First(l => l.GetProperty("code").GetString() == "towers").GetProperty("groupId").GetGuid());
    }

    [Fact]
    public async Task LayerSymbology_IsSeededAndCanBeEditedByLayerAdminsOnly()
    {
        var admin = fixture.NewSession(TestUsers.Admin);
        var viewer = fixture.NewSession(TestUsers.Viewer);
        var catalog = (await admin.GetJsonAsync("/api/v1/catalog")).Json;
        var towers = catalog.GetProperty("layers").EnumerateArray().First(l => l.GetProperty("code").GetString() == "towers");
        var towersId = towers.GetProperty("id").GetGuid();
        var originalStyle = towers.GetProperty("style").Clone();
        Assert.Equal("triangle", originalStyle.GetProperty("markerShape").GetString());
        Assert.Equal("solid", originalStyle.GetProperty("lineDash").GetString());
        Assert.Equal("none", originalStyle.GetProperty("hatchPattern").GetString());
        var lines = catalog.GetProperty("layers").EnumerateArray().First(l => l.GetProperty("code").GetString() == "lines");
        var substations = catalog.GetProperty("layers").EnumerateArray().First(l => l.GetProperty("code").GetString() == "substations");
        Assert.Equal("solid", lines.GetProperty("style").GetProperty("lineDash").GetString());
        Assert.Equal("solid", substations.GetProperty("style").GetProperty("lineDash").GetString());
        Assert.Equal("diagonal", substations.GetProperty("style").GetProperty("hatchPattern").GetString());

        var update = new
        {
            color = "#123456", strokeColor = "#123456", fillColor = "#ffaa00", strokeWidth = 5.0, fillOpacity = 0.7, radius = 11.0,
            markerShape = "star", lineDash = "dashed",
            markerImage = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            hatchPattern = "cross", hatchColor = "#00ff00", hatchOpacity = 0.8, hatchSpacing = 12.0
        };
        var saved = await admin.PutJsonAsync($"/api/v1/admin/layers/{towersId}/style", update);
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        var after = (await admin.GetJsonAsync("/api/v1/catalog")).Json.GetProperty("layers").EnumerateArray().First(l => l.GetProperty("id").GetGuid() == towersId).GetProperty("style");
        Assert.Equal("star", after.GetProperty("markerShape").GetString());
        Assert.Equal("dashed", after.GetProperty("lineDash").GetString());
        Assert.Equal("#ffaa00", after.GetProperty("fillColor").GetString());
        Assert.Equal(5.0, after.GetProperty("strokeWidth").GetDouble());
        Assert.Equal(0.7, after.GetProperty("fillOpacity").GetDouble());
        Assert.Equal(11.0, after.GetProperty("radius").GetDouble());
        Assert.StartsWith("data:image/png;base64,", after.GetProperty("markerImage").GetString());
        Assert.Equal("cross", after.GetProperty("hatchPattern").GetString());
        Assert.Equal("#00ff00", after.GetProperty("hatchColor").GetString());
        Assert.Equal(0.8, after.GetProperty("hatchOpacity").GetDouble());
        Assert.Equal(12.0, after.GetProperty("hatchSpacing").GetDouble());

        Assert.Equal(HttpStatusCode.Forbidden, (await viewer.PutJsonAsync($"/api/v1/admin/layers/{towersId}/style", update)).StatusCode);
        var invalid = await admin.PutJsonAsync($"/api/v1/admin/layers/{towersId}/style", update with { markerShape = "hexagon" });
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        var invalidColor = await admin.PutJsonAsync($"/api/v1/admin/layers/{towersId}/style", update with { color = "red" });
        Assert.Equal(HttpStatusCode.BadRequest, invalidColor.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PutJsonAsync($"/api/v1/admin/layers/{towersId}/style", update with { hatchPattern = "zigzag" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PutJsonAsync($"/api/v1/admin/layers/{towersId}/style", update with { hatchSpacing = 100.0 })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PutJsonAsync($"/api/v1/admin/layers/{towersId}/style", update with { markerImage = "data:image/jpeg;base64,AAAA" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PutJsonAsync($"/api/v1/admin/layers/{towersId}/style", update with { markerImage = "data:image/png;base64,AAAA" })).StatusCode);
        var cleared = await admin.PutJsonAsync($"/api/v1/admin/layers/{towersId}/style", update with { markerImage = "", hatchPattern = "none" });
        Assert.Equal(HttpStatusCode.OK, cleared.StatusCode);
        Assert.False(cleared.Json.GetProperty("style").TryGetProperty("markerImage", out _));
        Assert.Equal("none", cleared.Json.GetProperty("style").GetProperty("hatchPattern").GetString());

        var restore = await admin.PutJsonAsync($"/api/v1/admin/layers/{towersId}/style", new
        {
            color = originalStyle.GetProperty("color").GetString(), strokeColor = originalStyle.GetProperty("strokeColor").GetString(),
            fillColor = originalStyle.GetProperty("fillColor").GetString(), strokeWidth = originalStyle.GetProperty("strokeWidth").GetDouble(),
            fillOpacity = originalStyle.GetProperty("fillOpacity").GetDouble(), radius = originalStyle.GetProperty("radius").GetDouble(),
            markerShape = originalStyle.GetProperty("markerShape").GetString(), lineDash = originalStyle.GetProperty("lineDash").GetString(),
            hatchPattern = originalStyle.GetProperty("hatchPattern").GetString(), hatchColor = originalStyle.GetProperty("hatchColor").GetString(),
            hatchOpacity = originalStyle.GetProperty("hatchOpacity").GetDouble(), hatchSpacing = originalStyle.GetProperty("hatchSpacing").GetDouble()
        });
        Assert.Equal(HttpStatusCode.OK, restore.StatusCode);
    }

    [Fact]
    public async Task DataExchange_GeoJsonExport_IsAreaScoped_And_ImportNeedsFieldImportPermission()
    {
        var admin = fixture.NewSession(TestUsers.Admin);
        var limited = fixture.NewSession(TestUsers.Limited);
        var catalog = (await admin.GetJsonAsync("/api/v1/catalog")).Json;
        var towersId = catalog.GetProperty("layers").EnumerateArray().First(l => l.GetProperty("code").GetString() == "towers").GetProperty("id").GetGuid();

        var limitedExport = await limited.GetJsonAsync($"/api/v1/export/layers/{towersId}?format=geojson");
        Assert.Equal(HttpStatusCode.OK, limitedExport.StatusCode);
        var limitedFeatures = limitedExport.Json.GetProperty("features").EnumerateArray().ToList();
        Assert.NotEmpty(limitedFeatures);
        Assert.All(limitedFeatures, f => Assert.Equal("AM-01", f.GetProperty("properties").GetProperty("area_code").GetString()));
        var limitedCodes = limitedFeatures.Select(f => f.GetProperty("properties").GetProperty("business_code").GetString()).ToHashSet();
        Assert.Contains("T-002", limitedCodes);
        Assert.Contains("T-003", limitedCodes);
        Assert.DoesNotContain("T-001", limitedCodes);
        Assert.DoesNotContain("T-004", limitedCodes);
        var firstTower = limitedFeatures.First(f => f.GetProperty("properties").GetProperty("business_code").GetString() == "T-002");
        Assert.Equal("Point", firstTower.GetProperty("geometry").GetProperty("type").GetString());
        Assert.Equal(2, firstTower.GetProperty("geometry").GetProperty("coordinates").GetArrayLength());
        Assert.True(firstTower.GetProperty("properties").TryGetProperty("height_m", out _));

        var adminExport = await admin.GetJsonAsync($"/api/v1/export/layers/{towersId}?format=geojson");
        Assert.Equal(HttpStatusCode.OK, adminExport.StatusCode);
        var adminCodes = adminExport.Json.GetProperty("features").EnumerateArray().Select(f => f.GetProperty("properties").GetProperty("business_code").GetString()).ToHashSet();
        Assert.Contains("T-001", adminCodes);
        Assert.Contains("T-004", adminCodes);
        Assert.True(adminCodes.Count > limitedCodes.Count);

        Assert.Equal(HttpStatusCode.BadRequest, (await admin.GetJsonAsync($"/api/v1/export/layers/{towersId}?format=mdb")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await limited.PostJsonAsync("/api/v1/import/layers", new { })).StatusCode);
        var noMultipart = await admin.PostJsonAsync("/api/v1/import/layers", new { });
        Assert.Equal(HttpStatusCode.BadRequest, noMultipart.StatusCode);
        Assert.Equal("invalid_request", noMultipart.Json.GetProperty("code").GetString());
    }

    [Fact]
    public async Task DataExchange_WholeNetworkExport_IncludesEveryLayer_AndRespectsAreaScope()
    {
        var admin = fixture.NewSession(TestUsers.Admin);
        var limited = fixture.NewSession(TestUsers.Limited);
        var catalog = (await admin.GetJsonAsync("/api/v1/catalog")).Json;
        var towersId = catalog.GetProperty("layers").EnumerateArray().First(l => l.GetProperty("code").GetString() == "towers").GetProperty("id").GetGuid();

        static List<string> Keys(JsonElement features) => features.EnumerateArray()
            .Select(f => $"{f.GetProperty("properties").GetProperty("layer_code").GetString()}|{f.GetProperty("properties").GetProperty("business_code").GetString()}")
            .OrderBy(x => x, StringComparer.Ordinal).ToList();
        static List<string> FeatureKeys(JsonElement features) => features.EnumerateArray()
            .Select(f => $"{f.GetProperty("properties").GetProperty("layerCode").GetString()}|{f.GetProperty("properties").GetProperty("businessCode").GetString()}")
            .OrderBy(x => x, StringComparer.Ordinal).ToList();

        var adminFeatures = (await admin.GetJsonAsync("/api/v1/features")).Json.GetProperty("features");
        var raw = await admin.SendRawAsync(HttpMethod.Get, "/api/v1/export/network?format=geojson");
        Assert.Equal(HttpStatusCode.OK, raw.StatusCode);
        Assert.Contains("geo+json", raw.Content.Headers.ContentType!.ToString());
        using var doc = JsonDocument.Parse(await raw.Content.ReadAsStringAsync());
        var features = doc.RootElement.GetProperty("features");
        Assert.Equal("FeatureCollection", doc.RootElement.GetProperty("type").GetString());
        Assert.Equal(FeatureKeys(adminFeatures), Keys(features));
        var layerCodes = features.EnumerateArray()
            .Select(f => f.GetProperty("properties").GetProperty("layer_code").GetString()).ToHashSet();
        Assert.Contains("towers", layerCodes);
        Assert.Contains("lines", layerCodes);
        Assert.Contains("substations", layerCodes);
        Assert.Contains("transformers", layerCodes);
        Assert.Contains(features.EnumerateArray(), f => f.GetProperty("geometry").GetProperty("type").GetString() == "Point");
        Assert.Contains(features.EnumerateArray(), f => f.GetProperty("geometry").GetProperty("type").GetString() == "LineString");
        Assert.Contains(features.EnumerateArray(), f => f.GetProperty("geometry").GetProperty("type").GetString() == "Polygon");
        var tower = features.EnumerateArray().First(f => f.GetProperty("properties").GetProperty("business_code").GetString() == "T-002");
        var towerProps = tower.GetProperty("properties");
        Assert.Equal("towers", towerProps.GetProperty("layer_code").GetString());
        Assert.Equal("tower", towerProps.GetProperty("type_code").GetString());
        Assert.False(string.IsNullOrWhiteSpace(towerProps.GetProperty("layer_title").GetString()));
        Assert.True(towerProps.TryGetProperty("height_m", out _));
        Assert.Equal("AM-01", towerProps.GetProperty("area_code").GetString());

        // The same export for a user limited to AM-01 contains only AM-01 features.
        var limitedFeatures = (await limited.GetJsonAsync("/api/v1/features")).Json.GetProperty("features");
        var limitedRaw = await limited.SendRawAsync(HttpMethod.Get, "/api/v1/export/network?format=geojson");
        Assert.Equal(HttpStatusCode.OK, limitedRaw.StatusCode);
        using var limitedDoc = JsonDocument.Parse(await limitedRaw.Content.ReadAsStringAsync());
        var limitedExported = limitedDoc.RootElement.GetProperty("features");
        Assert.Equal(FeatureKeys(limitedFeatures), Keys(limitedExported));
        Assert.NotEmpty(limitedExported.EnumerateArray());
        Assert.All(limitedExported.EnumerateArray(), f => Assert.Equal("AM-01", f.GetProperty("properties").GetProperty("area_code").GetString()));
        Assert.True(limitedExported.GetArrayLength() < features.GetArrayLength());
        var limitedCodes = limitedExported.EnumerateArray().Select(f => f.GetProperty("properties").GetProperty("business_code").GetString()).ToHashSet();
        Assert.DoesNotContain("T-001", limitedCodes);
        Assert.DoesNotContain("T-004", limitedCodes);
        Assert.Contains("T-002", limitedCodes);

        // Optional layerIds narrows the whole-network export to the selected layers.
        var towersOnly = await admin.GetJsonAsync($"/api/v1/export/network?format=geojson&layerIds={towersId}");
        Assert.Equal(HttpStatusCode.OK, towersOnly.StatusCode);
        var towersOnlyFeatures = towersOnly.Json.GetProperty("features").EnumerateArray().ToList();
        Assert.NotEmpty(towersOnlyFeatures);
        Assert.All(towersOnlyFeatures, f => Assert.Equal("towers", f.GetProperty("properties").GetProperty("layer_code").GetString()));
        var expectedTowerCount = adminFeatures.EnumerateArray().Count(f => f.GetProperty("properties").GetProperty("layerCode").GetString() == "towers");
        Assert.Equal(expectedTowerCount, towersOnlyFeatures.Count);

        Assert.Equal(HttpStatusCode.BadRequest, (await admin.GetJsonAsync("/api/v1/export/network?format=mdb")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.GetJsonAsync($"/api/v1/export/network?format=geojson&layerIds={Guid.NewGuid()}")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.GetJsonAsync("/api/v1/export/network?format=geojson&layerIds=not-a-guid")).StatusCode);
    }

    [Fact]
    public async Task DataExchange_PolygonExport_PreviewsAndExportsOnlyFeaturesInDrawnPolygon()
    {
        var admin = fixture.NewSession(TestUsers.Admin);
        var limited = fixture.NewSession(TestUsers.Limited);
        var small = Polygon((51.39, 35.70), (51.41, 35.70), (51.41, 35.72), (51.39, 35.72));

        var preview = await admin.PostJsonAsync("/api/v1/export/polygon/preview", new { geometry = small });
        Assert.Equal(HttpStatusCode.OK, preview.StatusCode);
        var total = preview.Json.GetProperty("total").GetInt32();
        Assert.True(total >= 2, $"polygon preview should find the tower and the lines around it, got {total}");
        var previewLayers = preview.Json.GetProperty("layers").EnumerateArray().ToList();
        Assert.Equal(total, previewLayers.Sum(l => l.GetProperty("count").GetInt32()));
        var towerPreview = previewLayers.First(l => l.GetProperty("layerCode").GetString() == "towers");
        Assert.Equal(1, towerPreview.GetProperty("count").GetInt32()); // only T-002 is inside this box
        Assert.Contains(previewLayers, l => l.GetProperty("layerCode").GetString() == "lines");
        Assert.DoesNotContain(previewLayers, l => l.GetProperty("layerCode").GetString() == "substations");
        Assert.DoesNotContain(previewLayers, l => l.GetProperty("layerCode").GetString() == "transformers");

        var export = await admin.PostJsonAsync("/api/v1/export/polygon?format=geojson", new { geometry = small });
        Assert.Equal(HttpStatusCode.OK, export.StatusCode);
        var features = export.Json.GetProperty("features").EnumerateArray().ToList();
        Assert.Equal(total, features.Count);
        var codes = features.Select(f => f.GetProperty("properties").GetProperty("business_code").GetString()).ToHashSet();
        Assert.Contains("T-002", codes);
        Assert.DoesNotContain("T-001", codes);
        Assert.DoesNotContain("T-003", codes);
        Assert.All(features, f => Assert.True(f.GetProperty("properties").TryGetProperty("layer_code", out _)));
        Assert.Contains(features, f => f.GetProperty("geometry").GetProperty("type").GetString() == "LineString");

        // A bigger polygon spans all three areas: the export still only contains the caller's areas.
        var big = Polygon((51.30, 35.64), (51.55, 35.64), (51.55, 35.76), (51.30, 35.76));
        var limitedExport = await limited.PostJsonAsync("/api/v1/export/polygon?format=geojson", new { geometry = big });
        Assert.Equal(HttpStatusCode.OK, limitedExport.StatusCode);
        var limitedFeatures = limitedExport.Json.GetProperty("features").EnumerateArray().ToList();
        Assert.NotEmpty(limitedFeatures);
        Assert.All(limitedFeatures, f => Assert.Equal("AM-01", f.GetProperty("properties").GetProperty("area_code").GetString()));
        var limitedCodes = limitedFeatures.Select(f => f.GetProperty("properties").GetProperty("business_code").GetString()).ToHashSet();
        Assert.Contains("T-002", limitedCodes);
        Assert.DoesNotContain("T-001", limitedCodes);
        Assert.DoesNotContain("T-004", limitedCodes);
        var adminBig = await admin.PostJsonAsync("/api/v1/export/polygon?format=geojson", new { geometry = big });
        Assert.Equal(HttpStatusCode.OK, adminBig.StatusCode);
        Assert.True(adminBig.Json.GetProperty("features").GetArrayLength() > limitedFeatures.Count);
        var limitedPreview = await limited.PostJsonAsync("/api/v1/export/polygon/preview", new { geometry = big });
        Assert.Equal(HttpStatusCode.OK, limitedPreview.StatusCode);
        Assert.Equal(limitedFeatures.Count, limitedPreview.Json.GetProperty("total").GetInt32());

        // A polygon that contains no equipment previews zero and refuses the export with 422.
        var far = Polygon((52.0, 36.0), (52.1, 36.0), (52.1, 36.1), (52.0, 36.1));
        var emptyPreview = await admin.PostJsonAsync("/api/v1/export/polygon/preview", new { geometry = far });
        Assert.Equal(HttpStatusCode.OK, emptyPreview.StatusCode);
        Assert.Equal(0, emptyPreview.Json.GetProperty("total").GetInt32());
        Assert.Empty(emptyPreview.Json.GetProperty("layers").EnumerateArray());
        var emptyExport = await admin.PostJsonAsync("/api/v1/export/polygon?format=geojson", new { geometry = far });
        Assert.Equal(HttpStatusCode.UnprocessableEntity, emptyExport.StatusCode);
        Assert.Equal("empty_selection", emptyExport.Json.GetProperty("code").GetString());

        // Only a valid polygon is accepted.
        var pointPreview = await admin.PostJsonAsync("/api/v1/export/polygon/preview", new { geometry = Point(51.40, 35.71) });
        Assert.Equal(HttpStatusCode.BadRequest, pointPreview.StatusCode);
        var bowTie = Polygon((51.39, 35.70), (51.41, 35.72), (51.41, 35.70), (51.39, 35.72));
        var invalidPreview = await admin.PostJsonAsync("/api/v1/export/polygon/preview", new { geometry = bowTie });
        Assert.Equal(HttpStatusCode.BadRequest, invalidPreview.StatusCode);
        var missingGeometry = await admin.PostJsonAsync("/api/v1/export/polygon/preview", new { });
        Assert.Equal(HttpStatusCode.BadRequest, missingGeometry.StatusCode);
        var outOfRange = Polygon((190, 35.70), (191, 35.70), (191, 35.72), (190, 35.72));
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostJsonAsync("/api/v1/export/polygon/preview", new { geometry = outOfRange })).StatusCode);

        // layerIds narrows the preview and the export; unknown layers and unsupported formats are rejected.
        var catalog = (await admin.GetJsonAsync("/api/v1/catalog")).Json;
        var towersId = catalog.GetProperty("layers").EnumerateArray().First(l => l.GetProperty("code").GetString() == "towers").GetProperty("id").GetGuid();
        var onlyTowersPreview = await admin.PostJsonAsync("/api/v1/export/polygon/preview", new { geometry = small, layerIds = new[] { towersId } });
        Assert.Equal(HttpStatusCode.OK, onlyTowersPreview.StatusCode);
        Assert.Equal(1, onlyTowersPreview.Json.GetProperty("total").GetInt32());
        Assert.Equal("towers", onlyTowersPreview.Json.GetProperty("layers").EnumerateArray().Single().GetProperty("layerCode").GetString());
        var onlyTowersExport = await admin.PostJsonAsync("/api/v1/export/polygon?format=geojson", new { geometry = small, layerIds = new[] { towersId } });
        Assert.Equal(HttpStatusCode.OK, onlyTowersExport.StatusCode);
        var onlyTowersFeatures = onlyTowersExport.Json.GetProperty("features").EnumerateArray().ToList();
        Assert.Single(onlyTowersFeatures);
        Assert.Equal("T-002", onlyTowersFeatures[0].GetProperty("properties").GetProperty("business_code").GetString());
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostJsonAsync("/api/v1/export/polygon?format=mdb", new { geometry = small })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostJsonAsync("/api/v1/export/polygon?format=geojson", new { geometry = small, layerIds = new[] { Guid.NewGuid() } })).StatusCode);
    }

    [Fact]
    public async Task CompositeTemplate_IsCapturedFromDrawnModel_AndStampsChildrenWithOffsets()
    {
        var editor = fixture.NewSession(TestUsers.Editor);
        var viewer = fixture.NewSession(TestUsers.Viewer);
        var substationId = await editor.TypeIdAsync("substation");
        var transformerId = await editor.TypeIdAsync("transformer");
        var branchId = await editor.CreateBranchAsync("قالب پست و ترانس آزمون");

        var parentPolygon = Polygon((51.495, 35.655), (51.505, 35.655), (51.505, 35.665), (51.495, 35.665));
        var parent = await editor.PostJsonAsync("/api/v1/features", new
        {
            branchId, typeId = substationId, businessCode = "S-TPL", attrs = new { voltage_kv = 230, capacity_mva = 320, ownership = "regional" }, geometry = parentPolygon
        });
        Assert.Equal(HttpStatusCode.Created, parent.StatusCode);
        var parentId = parent.Json.GetProperty("id").GetGuid();
        var modelLonScale = 111320.0 * Math.Cos(35.66 * Math.PI / 180);
        var tr1 = await editor.PostJsonAsync("/api/v1/features", new
        {
            branchId, typeId = transformerId, businessCode = "TR-TPL1", attrs = new { capacity_mva = 160, voltage_kv = 230, cooling = "onan" }, geometry = Point(51.50 + 25 / modelLonScale, 35.66 + 15 / 111320.0)
        });
        var tr2 = await editor.PostJsonAsync("/api/v1/features", new
        {
            branchId, typeId = transformerId, businessCode = "TR-TPL2", attrs = new { capacity_mva = 160, voltage_kv = 230, cooling = "onaf" }, geometry = Point(51.50 - 25 / modelLonScale, 35.66 - 15 / 111320.0)
        });
        Assert.Equal(HttpStatusCode.Created, tr1.StatusCode);
        Assert.Equal(HttpStatusCode.Created, tr2.StatusCode);

        var capture = await editor.PostJsonAsync("/api/v1/templates/from-branch", new
        {
            branchId, parentFeatureId = parentId, childFeatureIds = new[] { tr1.Json.GetProperty("id").GetGuid(), tr2.Json.GetProperty("id").GetGuid() },
            name = "قالب دو ترانس آزمون", description = "کپچر از مدل ترسیم‌شده"
        });
        Assert.Equal(HttpStatusCode.Created, capture.StatusCode);
        var templateId = capture.Json.GetProperty("id").GetGuid();
        Assert.Equal(substationId, capture.Json.GetProperty("typeId").GetGuid());
        Assert.Equal("regional", capture.Json.GetProperty("defaults").GetProperty("ownership").GetString());
        var components = capture.Json.GetProperty("composite").GetProperty("components").EnumerateArray().ToList();
        Assert.Equal(2, components.Count);
        Assert.All(components, c => Assert.Equal(transformerId, c.GetProperty("typeId").GetGuid()));
        Assert.Equal("Point", components[0].GetProperty("relativeGeometry").GetProperty("type").GetString());
        Assert.Equal(HttpStatusCode.Forbidden, (await viewer.PostJsonAsync("/api/v1/templates/from-branch", new { branchId, parentFeatureId = parentId, childFeatureIds = new[] { tr1.Json.GetProperty("id").GetGuid() }, name = "غیرمجاز" })).StatusCode);
        var listedTemplates = await editor.GetJsonAsync($"/api/v1/templates?typeId={substationId}");
        Assert.Contains(listedTemplates.Json.GetProperty("items").EnumerateArray(), t => t.GetProperty("name").GetString() == "پست ۲۳۰ کیلوولت با دو ترانسفورماتور قدرت" && t.GetProperty("composite").ValueKind == JsonValueKind.Object);

        // Stamp the template: drawing only the parent polygon creates both transformers at their saved relative offsets.
        var stampedPolygon = Polygon((51.465, 35.655), (51.475, 35.655), (51.475, 35.665), (51.465, 35.665));
        var stamped = await editor.PostJsonAsync("/api/v1/features", new
        {
            branchId, typeId = substationId, templateId, businessCode = "S-TPL2", attrs = new { }, geometry = stampedPolygon
        });
        Assert.Equal(HttpStatusCode.Created, stamped.StatusCode);
        Assert.Equal("S-TPL2", stamped.Json.GetProperty("properties").GetProperty("businessCode").GetString());
        var branchFeatures = (await editor.GetJsonAsync($"/api/v1/features?branchId={branchId}")).Json.GetProperty("features").EnumerateArray().ToList();
        var stampedChildren = branchFeatures.Where(f => f.GetProperty("properties").GetProperty("typeCode").GetString() == "transformer" && f.GetProperty("properties").GetProperty("businessCode").GetString()!.StartsWith("S-TPL2-")).ToList();
        Assert.Equal(2, stampedChildren.Count);
        var childCodes = stampedChildren.Select(f => f.GetProperty("properties").GetProperty("businessCode").GetString()).OrderBy(x => x).ToArray();
        Assert.Equal(new[] { "S-TPL2-1", "S-TPL2-2" }, childCodes);
        var cooling = stampedChildren.Select(f => f.GetProperty("properties").GetProperty("attrs").GetProperty("cooling").GetString()).OrderBy(x => x).ToArray();
        Assert.Equal(new[] { "onaf", "onan" }, cooling);
        var childGeoms = stampedChildren.Select(f => f.GetProperty("geometry").GetProperty("coordinates").EnumerateArray().Select(v => v.GetDouble()).ToArray()).ToList();
        Assert.Contains(childGeoms, c => Math.Abs(c[0] - (51.47 + 25 / (111320.0 * Math.Cos(35.66 * Math.PI / 180)))) < 1e-6 && Math.Abs(c[1] - (35.66 + 15 / 111320.0)) < 1e-6);
        Assert.Contains(childGeoms, c => Math.Abs(c[0] - (51.47 - 25 / (111320.0 * Math.Cos(35.66 * Math.PI / 180)))) < 1e-6 && Math.Abs(c[1] - (35.66 - 15 / 111320.0)) < 1e-6);
        Assert.All(stampedChildren, f => Assert.True(f.GetProperty("properties").GetProperty("isLocal").GetBoolean()));
    }
}
