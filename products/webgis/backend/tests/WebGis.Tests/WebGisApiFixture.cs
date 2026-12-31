using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Collections.Concurrent;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Testcontainers.PostgreSql;
using WebGis.Host.Gateway;
using Xunit;

namespace WebGis.Tests;

public static class TestUsers
{
    public sealed record Info(Guid UserId, Guid Sid, string Username, string Token);
    public static readonly Info Admin = new(Guid.Parse("11111111-1111-1111-1111-111111111111"), Guid.Parse("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"), "testmanager", "manager-token");
    public static readonly Info Editor = new(Guid.Parse("22222222-2222-2222-2222-222222222222"), Guid.Parse("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"), "testeditor", "editor-token");
    public static readonly Info Viewer = new(Guid.Parse("33333333-3333-3333-3333-333333333333"), Guid.Parse("cccccccc-cccc-cccc-cccc-cccccccccccc"), "testviewer", "viewer-token");
    public static readonly Info Temp = new(Guid.Parse("44444444-4444-4444-4444-444444444444"), Guid.Parse("dddddddd-dddd-dddd-dddd-dddddddddddd"), "testtemp", "temp-token");
    public static readonly Info Limited = new(Guid.Parse("55555555-5555-5555-5555-555555555555"), Guid.Parse("eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"), "testlimited", "limited-token");
    public static readonly Info Manager2 = new(Guid.Parse("66666666-6666-6666-6666-666666666666"), Guid.Parse("11111111-1111-1111-1111-111111111111"), "testmanager2", "manager2-token");
    public static readonly Info BasemapSession = new(Guid.Parse("77777777-7777-7777-7777-777777777777"), Guid.Parse("22222222-2222-2222-2222-222222222222"), "basemapsession", "basemap-session-token");
    public static readonly Info BasemapPerm = new(Guid.Parse("88888888-8888-8888-8888-888888888888"), Guid.Parse("33333333-3333-3333-3333-333333333333"), "basemapperm", "basemap-perm-token");
    public static readonly Info BasemapRestricted = new(Guid.Parse("99999999-9999-9999-9999-999999999999"), Guid.Parse("44444444-4444-4444-4444-444444444444"), "basemaprestricted", "basemap-restricted-token");
    public static readonly Info RestrictedManager = new(Guid.Parse("12121212-1212-1212-1212-121212121212"), Guid.Parse("abababab-abab-abab-abab-abababababab"), "restrictedmanager", "restricted-manager-token");
    public static readonly Info[] All = [Admin, Editor, Viewer, Temp, Limited, Manager2, BasemapSession, BasemapPerm, BasemapRestricted, RestrictedManager];
    public static Info Get(string username) => All.First(u => u.Username == username);
}

public sealed class FakeUamsGatewayClient : IUamsGatewayClient
{
    private static readonly string[] Viewer = ["WebGIS.Map.View", "WebGIS.Map.Profiles", "WebGIS.Map.Print", "WebGIS.Equipment.View", "WebGIS.Reports.Run", "WebGIS.Dashboards.View", "Login", "WebGIS.Login", "WebGIS.Areas.AM-01", "WebGIS.Areas.AM-02", "WebGIS.Areas.AM-03"];
    private static readonly string[] Editor = Viewer.Concat(["WebGIS.Equipment.Create", "WebGIS.Equipment.Update", "WebGIS.Equipment.Delete", "WebGIS.Versioning.EditPrivate", "WebGIS.Versioning.Reconcile", "WebGIS.Templates.Execute"]).Except(["WebGIS.Versioning.Post", "WebGIS.Administration.Layers"]).ToArray();
    private static readonly string[] LimitedEditor = Editor.Where(c => !c.StartsWith("WebGIS.Areas.", StringComparison.Ordinal)).Append("WebGIS.Areas.AM-01").ToArray();
    private static readonly string[] Manager = WebGisAuthSetup.KnownPermissions.Append("Login").Concat(["WebGIS.Login", "WebGIS.Areas.AM-01", "WebGIS.Areas.AM-02", "WebGIS.Areas.AM-03"]).ToArray();
    private static readonly string[] Restricted = Viewer.Append("WebGIS.Basemap.Restricted").ToArray();
    private static readonly string[] RestrictedManager = Manager.Append("WebGIS.Basemap.Restricted").ToArray();
    public static readonly ConcurrentDictionary<string, HashSet<string>> Denied = new(StringComparer.Ordinal);

    public static void Deny(string token, params string[] activities)
    {
        var set = Denied.GetOrAdd(token, _ => new HashSet<string>(StringComparer.OrdinalIgnoreCase));
        lock (set) foreach (var activity in activities) set.Add(activity);
    }

    public static void Allow(string token, params string[] activities)
    {
        if (!Denied.TryGetValue(token, out var set)) return;
        lock (set) foreach (var activity in activities) set.Remove(activity);
    }

    public Task<Dictionary<string, bool>> CheckBatchAsync(string accessToken, IEnumerable<string> activities, CancellationToken ct = default)
    {
        var allowed = accessToken switch
        {
            "viewer-token" => Viewer,
            "editor-token" => Editor,
            "manager-token" or "manager2-token" => Manager,
            "restricted-manager-token" => RestrictedManager,
            "limited-token" => LimitedEditor,
            "temp-token" => Viewer,
            "basemap-session-token" or "basemap-perm-token" => Viewer,
            "basemap-restricted-token" => Restricted,
            _ => []
        };
        if (Denied.TryGetValue(accessToken, out var denied))
            lock (denied) allowed = allowed.Where(a => !denied.Contains(a)).ToArray();
        return Task.FromResult(activities.Distinct().ToDictionary(a => a, a => allowed.Contains(a, StringComparer.OrdinalIgnoreCase), StringComparer.OrdinalIgnoreCase));
    }
    public Task<bool> ValidateSessionAsync(string accessToken, Guid sid, CancellationToken ct = default) => Task.FromResult(accessToken != "revoked-token");
    public Task<TokenSet> RefreshAsync(string refreshToken, CancellationToken ct = default) => Task.FromResult(new TokenSet("manager-token", refreshToken, DateTime.UtcNow.AddMinutes(10)));
}

public sealed class TestAuthHandler(IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder) : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    protected override Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        if (!Request.Headers.TryGetValue("X-Test-User", out var userValues) || string.IsNullOrEmpty(userValues.ToString()))
            return Task.FromResult(AuthenticateResult.NoResult());
        var info = TestUsers.Get(userValues.ToString());
        var claims = new[]
        {
            new Claim("sub", info.UserId.ToString()), new Claim("sid", info.Sid.ToString()),
            new Claim("name", info.Username), new Claim("preferred_username", info.Username),
            new Claim("display_name", info.Username), new Claim("subsystem", "WEBGIS")
        };
        var principal = new ClaimsPrincipal(new ClaimsIdentity(claims, "Test"));
        return Task.FromResult(AuthenticateResult.Success(new AuthenticationTicket(principal, "Test")));
    }
}

public sealed class WebGisApiFixture : IAsyncLifetime
{
    private PostgreSqlContainer? _database;
    public const string OutboxSecret = "test-webgis-outbox-secret";
    public WebApplicationFactory<Program> Factory { get; private set; } = null!;
    public BasemapSyntheticUpstream Upstream { get; private set; } = null!;

    public async Task InitializeAsync()
    {
        string connectionString;
        var externalConnection = Environment.GetEnvironmentVariable("TEST_POSTGRES_CONNECTION");
        if (!string.IsNullOrWhiteSpace(externalConnection))
        {
            connectionString = externalConnection;
        }
        else
        {
            _database = new PostgreSqlBuilder()
                .WithImage("postgis/postgis:18-3.6").WithDatabase("webgis_test").WithUsername("webgis").WithPassword("webgis_test_password").Build();
            await _database.StartAsync();
            connectionString = _database.GetConnectionString();
        }
        Upstream = new BasemapSyntheticUpstream();
        await Upstream.StartAsync();
        Environment.SetEnvironmentVariable("ConnectionStrings__WebGis", connectionString);
        Environment.SetEnvironmentVariable("Database__MigrateOnStartup", "true");
        Environment.SetEnvironmentVariable("Database__SeedOnStartup", "true");
        Environment.SetEnvironmentVariable("AllowedHosts", "*");
        Environment.SetEnvironmentVariable("Integration__UamsOutboxHmacSecret", OutboxSecret);
        Environment.SetEnvironmentVariable("Dashboard__LinkSigningKey", "test-dashboard-signing-key");
        Environment.SetEnvironmentVariable("Basemap__PreviewSigningKey", "test-basemap-preview-signing-key");
        Environment.SetEnvironmentVariable("Basemap__TileTimeoutMs", "450");
        Environment.SetEnvironmentVariable("Basemap__CapabilitiesTimeoutMs", "1200");
        Environment.SetEnvironmentVariable("Basemap__OperationalTokens__RefreshSkewSeconds", "0");
        Environment.SetEnvironmentVariable("Basemap__Cache__TtlSeconds", "120");
        Environment.SetEnvironmentVariable("Basemap__Cache__MaxBytes", "67108864");
        Environment.SetEnvironmentVariable("Basemap__SeedLocalFixture", "true");
        Environment.SetEnvironmentVariable("Basemap__LocalFixture__Enabled", "false");
        ConfigureUpstreamConnections(Upstream.BaseUrl);
        Factory = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment("Development");
            builder.ConfigureServices(services =>
            {
                services.AddAuthentication(options =>
                {
                    options.DefaultScheme = "Test";
                    options.DefaultAuthenticateScheme = "Test";
                    options.DefaultChallengeScheme = "Test";
                }).AddScheme<AuthenticationSchemeOptions, TestAuthHandler>("Test", _ => { });
                services.AddScoped<IUamsGatewayClient, FakeUamsGatewayClient>();
            });
        });
        using var _ = Factory.CreateClient();
        var store = Factory.Services.GetRequiredService<BffTokenStore>();
        foreach (var user in TestUsers.All) store.Set(user.Sid, new TokenSet(user.Token, "refresh-" + user.Token, DateTime.UtcNow.AddHours(1)));
    }

    public async Task DisposeAsync()
    {
        if (Factory is not null) await Factory.DisposeAsync();
        if (Upstream is not null) await Upstream.DisposeAsync();
        if (_database is not null) await _database.DisposeAsync();
    }

    private static void ConfigureUpstreamConnections(string baseUrl)
    {
        void Set(string key, string value) => Environment.SetEnvironmentVariable(key, value);
        void Pattern(string connection, string key, string template, string format = "image/png")
        {
            Set($"Basemap__Connections__{connection}__Xyz__Patterns__{key}__Title", key);
            Set($"Basemap__Connections__{connection}__Xyz__Patterns__{key}__Template", template);
            Set($"Basemap__Connections__{connection}__Xyz__Patterns__{key}__Format", format);
        }

        Set("Basemap__Connections__local-fixture__Label", "سرویس مصنوعی تست");
        Set("Basemap__Connections__local-fixture__BaseUrl", baseUrl);
        Set("Basemap__Connections__local-fixture__Version", "test-1");
        Set("Basemap__Connections__local-fixture__Auth__Mode", "Header");
        Set("Basemap__Connections__local-fixture__Auth__HeaderName", BasemapSyntheticUpstream.FixtureHeaderName);
        Set("Basemap__Connections__local-fixture__Auth__Token", BasemapSyntheticUpstream.FixtureToken);
        Pattern("local-fixture", "png", "/xyz/tiles/{z}/{x}/{y}.png");
        Pattern("local-fixture", "toggle", "/xyz/toggle/{z}/{x}/{y}.png");
        Pattern("local-fixture", "html", "/bad/html/{z}/{x}/{y}.png");
        Pattern("local-fixture", "oversized", "/bad/oversized/{z}/{x}/{y}.png");
        Pattern("local-fixture", "redirect", "/bad/redirect/{z}/{x}/{y}.png");
        Pattern("local-fixture", "slow", "/bad/slow/{z}/{x}/{y}.png");
        Pattern("local-fixture", "jpeg", "/xyz-jpeg/{z}/{x}/{y}.jpg", "image/jpeg");
        Pattern("local-fixture", "tms", "/xyz-tms/{z}/{x}/{y}.png");
        Set("Basemap__Connections__local-fixture__Xyz__Grids__webmercator-tms__Crs", "EPSG:3857");
        Set("Basemap__Connections__local-fixture__Xyz__Grids__webmercator-tms__Tms", "true");
        Set("Basemap__Connections__local-fixture__Xyz__Grids__webmercator-tms__MaxZoom", "3");
        Set("Basemap__Connections__local-fixture__Xyz__Grids__webmercator-tms__TileSizes__0__0", "256");
        Set("Basemap__Connections__local-fixture__Xyz__Grids__webmercator-tms__TileSizes__0__1", "256");
        Set("Basemap__Connections__local-fixture__Xyz__Grids__webmercator-tms__MinZoom", "0");
        Set("Basemap__Connections__local-fixture__Xyz__Grids__webmercator-tms__BaseResolution", "156543.03392804097");
        Set("Basemap__Connections__local-fixture__Xyz__Grids__webmercator-tms__Origin__0", "-20037508.342789244");
        Set("Basemap__Connections__local-fixture__Xyz__Grids__webmercator-tms__Origin__1", "20037508.342789244");
        Set("Basemap__Connections__local-fixture__Xyz__Grids__webmercator-tms__WorldExtent__0", "-20037508.342789244");
        Set("Basemap__Connections__local-fixture__Xyz__Grids__webmercator-tms__WorldExtent__1", "-20037508.342789244");
        Set("Basemap__Connections__local-fixture__Xyz__Grids__webmercator-tms__WorldExtent__2", "20037508.342789244");
        Set("Basemap__Connections__local-fixture__Xyz__Grids__webmercator-tms__WorldExtent__3", "20037508.342789244");

        Set("Basemap__Connections__wmts-org__Label", "سازمانی WMTS تست");
        Set("Basemap__Connections__wmts-org__Protocol", "wmts");
        Set("Basemap__Connections__wmts-org__ServiceKind", "organization");
        Set("Basemap__Connections__wmts-org__Version", "wmts-test-1");
        Set("Basemap__Connections__wmts-org__BaseUrl", baseUrl);
        Set("Basemap__Connections__wmts-org__Wmts__CapabilitiesPath", "/wmts?SERVICE=WMTS&REQUEST=GetCapabilities&VERSION=1.0.0");
        Set("Basemap__Connections__wmts-org__Wmts__Mode", "KVP");
        Set("Basemap__Connections__wmts-org__Wmts__KvpPath", "/wmts");
        Set("Basemap__Connections__wmts-org__Auth__Mode", "None");

        Set("Basemap__Connections__bad-wmts__Label", "WMTS با XML نامعتبر");
        Set("Basemap__Connections__bad-wmts__Protocol", "wmts");
        Set("Basemap__Connections__bad-wmts__ServiceKind", "organization");
        Set("Basemap__Connections__bad-wmts__Version", "bad-wmts-1");
        Set("Basemap__Connections__bad-wmts__BaseUrl", baseUrl);
        Set("Basemap__Connections__bad-wmts__Wmts__CapabilitiesPath", "/bad/wmts-capabilities");
        Set("Basemap__Connections__bad-wmts__Wmts__Mode", "KVP");
        Set("Basemap__Connections__bad-wmts__Wmts__KvpPath", "/wmts");
        Set("Basemap__Connections__bad-wmts__Auth__Mode", "None");

        Set("Basemap__Connections__operational-fixture__Label", "سرویس عملیاتی تست");
        Set("Basemap__Connections__operational-fixture__Protocol", "xyz");
        Set("Basemap__Connections__operational-fixture__ServiceKind", "operational");
        Set("Basemap__Connections__operational-fixture__Version", "op-test-1");
        Set("Basemap__Connections__operational-fixture__BaseUrl", baseUrl);
        Set("Basemap__Connections__operational-fixture__Xyz__Grids__webmercator__Crs", "EPSG:3857");
        Set("Basemap__Connections__operational-fixture__Xyz__Grids__webmercator__MinZoom", "0");
        Set("Basemap__Connections__operational-fixture__Xyz__Grids__webmercator__MaxZoom", "2");
        Set("Basemap__Connections__operational-fixture__Xyz__Grids__webmercator__Tms", "false");
        Set("Basemap__Connections__operational-fixture__Xyz__Grids__webmercator__TileSizes__0__0", "256");
        Set("Basemap__Connections__operational-fixture__Xyz__Grids__webmercator__TileSizes__0__1", "256");
        Set("Basemap__Connections__operational-fixture__Xyz__Grids__webmercator__BaseResolution", "156543.03392804097");
        Set("Basemap__Connections__operational-fixture__Xyz__Grids__webmercator__Origin__0", "-20037508.342789244");
        Set("Basemap__Connections__operational-fixture__Xyz__Grids__webmercator__Origin__1", "20037508.342789244");
        Set("Basemap__Connections__operational-fixture__Xyz__Grids__webmercator__WorldExtent__0", "-20037508.342789244");
        Set("Basemap__Connections__operational-fixture__Xyz__Grids__webmercator__WorldExtent__1", "-20037508.342789244");
        Set("Basemap__Connections__operational-fixture__Xyz__Grids__webmercator__WorldExtent__2", "20037508.342789244");
        Set("Basemap__Connections__operational-fixture__Xyz__Grids__webmercator__WorldExtent__3", "20037508.342789244");
        Pattern("operational-fixture", "png", "/xyz/operational/{z}/{x}/{y}.png");
        Set("Basemap__Connections__operational-fixture__Auth__Mode", "OAuthClientCredentials");
        Set("Basemap__Connections__operational-fixture__Auth__TokenPath", "/oauth/token");
        Set("Basemap__Connections__operational-fixture__Auth__ClientId", "basemap-test-client");
        Set("Basemap__Connections__operational-fixture__Auth__ClientSecret", "basemap-test-secret");
        Set("Basemap__Connections__operational-fixture__Auth__Scope", "tiles");

        Set("Basemap__Connections__restricted-fixture__Label", "سرویس محدود تست");
        Set("Basemap__Connections__restricted-fixture__Protocol", "xyz");
        Set("Basemap__Connections__restricted-fixture__ServiceKind", "organization");
        Set("Basemap__Connections__restricted-fixture__Version", "restricted-test-1");
        Set("Basemap__Connections__restricted-fixture__BaseUrl", baseUrl);
        Set("Basemap__Connections__restricted-fixture__Xyz__Grids__webmercator__Crs", "EPSG:3857");
        Set("Basemap__Connections__restricted-fixture__Xyz__Grids__webmercator__MinZoom", "0");
        Set("Basemap__Connections__restricted-fixture__Xyz__Grids__webmercator__MaxZoom", "2");
        Set("Basemap__Connections__restricted-fixture__Xyz__Grids__webmercator__Tms", "false");
        Set("Basemap__Connections__restricted-fixture__Xyz__Grids__webmercator__TileSizes__0__0", "256");
        Set("Basemap__Connections__restricted-fixture__Xyz__Grids__webmercator__TileSizes__0__1", "256");
        Set("Basemap__Connections__restricted-fixture__Xyz__Grids__webmercator__BaseResolution", "156543.03392804097");
        Set("Basemap__Connections__restricted-fixture__Xyz__Grids__webmercator__Origin__0", "-20037508.342789244");
        Set("Basemap__Connections__restricted-fixture__Xyz__Grids__webmercator__Origin__1", "20037508.342789244");
        Set("Basemap__Connections__restricted-fixture__Xyz__Grids__webmercator__WorldExtent__0", "-20037508.342789244");
        Set("Basemap__Connections__restricted-fixture__Xyz__Grids__webmercator__WorldExtent__1", "-20037508.342789244");
        Set("Basemap__Connections__restricted-fixture__Xyz__Grids__webmercator__WorldExtent__2", "20037508.342789244");
        Set("Basemap__Connections__restricted-fixture__Xyz__Grids__webmercator__WorldExtent__3", "20037508.342789244");
        Pattern("restricted-fixture", "png", "/xyz/restricted/{z}/{x}/{y}.png");
        Set("Basemap__Connections__restricted-fixture__Auth__Mode", "None");
        Set("Basemap__Policies__restricted__Title", "محدود آزمایشی");
        Set("Basemap__Policies__restricted__RequiredActivities__0", "WebGIS.Map.View");
        Set("Basemap__Policies__restricted__RequiredActivities__1", "WebGIS.Basemap.Restricted");
        Set("Basemap__Policies__restricted__AllowSharedCache", "false");
    }

    public TestSession NewSession(TestUsers.Info? user = null) => new(Factory.CreateClient(new WebApplicationFactoryClientOptions
    {
        BaseAddress = new Uri("http://localhost"), AllowAutoRedirect = false, HandleCookies = true
    }), user ?? TestUsers.Admin);
}

public sealed record JsonResponse(HttpStatusCode StatusCode, JsonElement Json)
{
    public int StatusCodeInt => (int)StatusCode;
}

public sealed class TestSession(HttpClient client, TestUsers.Info user)
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web) { PropertyNameCaseInsensitive = true };
    private string? _csrf;
    public HttpClient Client { get; } = client;
    public TestUsers.Info User { get; } = user;

    private void Capture(HttpResponseMessage response)
    {
        if (response.Headers.TryGetValues("Set-Cookie", out var values))
            foreach (var value in values)
            {
                var match = System.Text.RegularExpressions.Regex.Match(value, @"webgis_csrf=([^;]+)");
                if (match.Success) _csrf = match.Groups[1].Value;
            }
    }

    public async Task<HttpResponseMessage> SendRawAsync(HttpMethod method, string path, object? body = null, bool ensureCsrf = true, IDictionary<string, string>? headers = null)
    {
        if (ensureCsrf && _csrf is null)
        {
            using var csrfRequest = new HttpRequestMessage(HttpMethod.Get, "/api/v1/auth/csrf");
            csrfRequest.Headers.TryAddWithoutValidation("X-Test-User", User.Username);
            using var csrfResponse = await Client.SendAsync(csrfRequest);
            Capture(csrfResponse);
        }
        var request = new HttpRequestMessage(method, path);
        request.Headers.TryAddWithoutValidation("X-Test-User", User.Username);
        if (!string.Equals(method.Method, "GET", StringComparison.OrdinalIgnoreCase) && !string.Equals(method.Method, "HEAD", StringComparison.OrdinalIgnoreCase) && ensureCsrf)
            request.Headers.TryAddWithoutValidation("X-CSRF-Token", _csrf ?? "");
        if (body is not null) request.Content = body is string text ? new StringContent(text, Encoding.UTF8, "application/json") : JsonContent.Create(body, options: JsonOptions);
        if (headers is not null) foreach (var header in headers) request.Headers.TryAddWithoutValidation(header.Key, header.Value);
        var response = await Client.SendAsync(request);
        Capture(response);
        return response;
    }

    public async Task<JsonResponse> SendAsync(HttpMethod method, string path, object? body = null, IDictionary<string, string>? headers = null)
    {
        var response = await SendRawAsync(method, path, body, headers: headers);
        var text = await response.Content.ReadAsStringAsync();
        JsonElement json = default;
        if (!string.IsNullOrWhiteSpace(text))
        {
            try { json = JsonDocument.Parse(text).RootElement.Clone(); } catch { json = JsonSerializer.SerializeToElement(new { raw = text }); }
        }
        return new JsonResponse(response.StatusCode, json);
    }
    public Task<JsonResponse> GetJsonAsync(string path) => SendAsync(HttpMethod.Get, path);
    public Task<JsonResponse> PostJsonAsync(string path, object? body = null) => SendAsync(HttpMethod.Post, path, body);
    public Task<JsonResponse> PutJsonAsync(string path, object? body = null) => SendAsync(HttpMethod.Put, path, body);
    public Task<JsonResponse> DeleteJsonAsync(string path) => SendAsync(HttpMethod.Delete, path);
}

public static class TestWebGisHelpers
{
    public static object Point(double lon, double lat) => new { type = "Point", coordinates = new[] { lon, lat } };
    public static object Line(params (double Lon, double Lat)[] points) => new { type = "LineString", coordinates = points.Select(p => new[] { p.Lon, p.Lat }).ToArray() };
    public static object Polygon(params (double Lon, double Lat)[] points)
    {
        var ring = points.Select(p => new[] { p.Lon, p.Lat }).ToList();
        if (ring.Count > 0) ring.Add(ring[0]);
        return new { type = "Polygon", coordinates = new[] { ring.ToArray() } };
    }
    public static async Task<Guid> CreateBranchAsync(this TestSession session, string name = "شعبه آزمون")
    {
        var r = await session.PostJsonAsync("/api/v1/versions/branches", new { name });
        Xunit.Assert.True(r.StatusCode is HttpStatusCode.Created, $"branch create failed {r.StatusCodeInt} {r.Json}");
        return r.Json.GetProperty("branch").GetProperty("id").GetGuid();
    }
    public static async Task<Guid> TypeIdAsync(this TestSession session, string code)
    {
        var c = await session.GetJsonAsync("/api/v1/catalog");
        return c.Json.GetProperty("entityTypes").EnumerateArray().First(t => t.GetProperty("code").GetString() == code).GetProperty("id").GetGuid();
    }
}
