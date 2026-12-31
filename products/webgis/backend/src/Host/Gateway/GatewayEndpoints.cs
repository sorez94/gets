using System.Text;
using System.Text.Json;
using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using WebGis.Host.Common;
using WebGis.Host.Data;
using static WebGis.Host.Gateway.GatewayDefaults;

namespace WebGis.Host.Gateway;

public sealed record DirectLoginRequest(string? Username, string? Password, string? CaptchaId, string? CaptchaCode);
public sealed record DirectOtpRequest(Guid ChallengeId, string? Code);

public static class GatewayEndpoints
{
    public static IEndpointRouteBuilder MapGatewayEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/api/v1/meta", (IConfiguration cfg) => Results.Ok(new
        {
            organizationName = cfg["App:OrganizationName"] ?? "شرکت نمونه انتقال برق",
            appTitle = cfg["App:Title"] ?? "سامانه عملیات مکانی شبکه انتقال برق (WebGIS)",
            version = "1.0.0"
        })).AllowAnonymous();
        app.MapGet("/api/v1/auth/login", Login).AllowAnonymous();
        app.MapPost("/api/v1/auth/login", Login).AllowAnonymous();
        app.MapGet("/api/v1/auth/csrf", (HttpContext ctx) => Results.Ok(new { token = IssueCsrf(ctx) })).AllowAnonymous();
        app.MapPost("/api/v1/auth/logout", Logout).RequireAuthorization();
        app.MapGet("/api/v1/auth/context", DirectContext).AllowAnonymous();
        app.MapGet("/api/v1/auth/captcha", DirectCaptcha).AllowAnonymous();
        app.MapPost("/api/v1/auth/direct-login", DirectLogin).AllowAnonymous();
        app.MapPost("/api/v1/auth/direct-otp", DirectOtp).AllowAnonymous();
        app.MapGet("/api/v1/me", Me).RequireAuthorization();
        app.MapPost("/api/v1/sessions/touch", Touch).RequireAuthorization();
        app.MapPost("/api/v1/sessions/presence", Presence).RequireAuthorization();
        app.MapPost("/api/v1/integration/events", IncomingEvent).AllowAnonymous();
        return app;
    }

    private static CookieOptions CsrfCookieOptions(HttpContext ctx) => new()
    {
        HttpOnly = false, SameSite = SameSiteMode.Lax, Path = "/", IsEssential = true,
        Secure = ctx.Request.IsHttps || (!ctx.Request.Host.Host.Contains("localhost", StringComparison.OrdinalIgnoreCase) && !ctx.Request.Host.Host.Contains("127.0.0.1"))
    };

    private static string IssueCsrf(HttpContext ctx)
    {
        var token = Crypto.NewToken(24);
        if (ctx.Request.Cookies[WebGisCsrfMiddleware.CookieName] is not { Length: > 0 } existing)
        {
            ctx.Response.Cookies.Append(WebGisCsrfMiddleware.CookieName, token, CsrfCookieOptions(ctx));
            return token;
        }
        return existing;
    }

    private static IResult Login(string? returnUrl)
    {
        var target = SafeUrl.Local(returnUrl, "/app/map");
        return Results.Redirect("/login?returnUrl=" + Uri.EscapeDataString(target));
    }

    private static async Task<IResult> Logout(HttpContext ctx, BffTokenStore tokens, IHttpClientFactory factory, IConfiguration cfg)
    {
        var sidText = ctx.User.FindFirst("sid")?.Value;
        if (Guid.TryParse(sidText, out var directSid) && tokens.TryGet(directSid, out var stored) && !string.IsNullOrWhiteSpace(stored.AccessToken))
        {
            try
            {
                using var request = new HttpRequestMessage(HttpMethod.Post, "api/v1/integration/logout");
                request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", stored.AccessToken);
                using var client = UamsDirectClient(factory, cfg);
                await client.SendAsync(request, ctx.RequestAborted);
            }
            catch { /* local sign-out must still succeed if UAMS is briefly unavailable */ }
        }
        if (Guid.TryParse(sidText, out var sid)) tokens.Remove(sid);
        await ctx.SignOutAsync(WebGisCookieScheme);
        ctx.Response.Cookies.Delete(WebGisCsrfMiddleware.CookieName, new CookieOptions { Path = "/" });
        return Results.NoContent();
    }

    private static HttpClient UamsDirectClient(IHttpClientFactory factory, IConfiguration cfg)
    {
        var client = factory.CreateClient();
        var baseUrl = cfg["Uams:InternalBaseUrl"] is { Length: > 0 } internalUrl ? internalUrl : cfg["Oidc:Authority"] ?? "http://localhost:5080";
        client.BaseAddress = new Uri(baseUrl.TrimEnd('/') + "/");
        client.Timeout = TimeSpan.FromSeconds(15);
        return client;
    }

    private static async Task<JsonElement> ReadUamsJsonAsync(HttpResponseMessage response, CancellationToken ct)
    {
        var text = await response.Content.ReadAsStringAsync(ct);
        using var doc = JsonDocument.Parse(text);
        return doc.RootElement.Clone();
    }

    private static async Task<IResult> DirectContext(string? username, IHttpClientFactory factory, IConfiguration cfg, CancellationToken ct)
    {
        try
        {
            using var client = UamsDirectClient(factory, cfg);
            var path = "api/v1/auth/login-context?subsystem=WEBGIS" + (string.IsNullOrWhiteSpace(username) ? "" : "&username=" + Uri.EscapeDataString(username.Trim()));
            using var response = await client.GetAsync(path, ct);
            var text = await response.Content.ReadAsStringAsync(ct);
            return Results.Text(text, "application/json; charset=utf-8", Encoding.UTF8, (int)response.StatusCode);
        }
        catch
        {
            return Results.Ok(new { captchaRequired = false, twoFactorRequired = false, unavailable = true });
        }
    }

    private static async Task<IResult> DirectCaptcha(IHttpClientFactory factory, IConfiguration cfg, CancellationToken ct)
    {
        try
        {
            using var client = UamsDirectClient(factory, cfg);
            using var response = await client.GetAsync("api/v1/integration/captcha?subsystem=WEBGIS", ct);
            var text = await response.Content.ReadAsStringAsync(ct);
            return Results.Text(text, "application/json; charset=utf-8", Encoding.UTF8, (int)response.StatusCode);
        }
        catch
        {
            return Results.Json(new { code = "uams_unavailable", detail = "سرویس هویت UAMS در دسترس نیست" }, statusCode: 503);
        }
    }

    private static async Task<IResult> DirectLogin(DirectLoginRequest request, HttpContext ctx, BffTokenStore tokens, IHttpClientFactory factory, IConfiguration cfg, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(request.Username) || string.IsNullOrEmpty(request.Password))
            return Results.Ok(new { succeeded = false, code = "invalid_request", message = "نام کاربری و رمز عبور الزامی است" });
        try
        {
            using var client = UamsDirectClient(factory, cfg);
            var payload = new
            {
                username = request.Username.Trim(), password = request.Password, subsystem = "WEBGIS",
                captchaId = request.CaptchaId, captchaCode = request.CaptchaCode, loginType = "internal"
            };
            using var content = new StringContent(JsonSerializer.Serialize(payload, ApiJson.Options), Encoding.UTF8, "application/json");
            using var response = await client.PostAsync("api/v1/integration/login", content, ct);
            var root = await ReadUamsJsonAsync(response, ct);
            return await CompleteDirectAsync(ctx, root, tokens);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException)
        {
            return Results.Json(new { succeeded = false, code = "uams_unavailable", message = "سرویس هویت UAMS در دسترس نیست" }, statusCode: 503);
        }
    }

    private static async Task<IResult> DirectOtp(DirectOtpRequest request, HttpContext ctx, BffTokenStore tokens, IHttpClientFactory factory, IConfiguration cfg, CancellationToken ct)
    {
        if (request.ChallengeId == Guid.Empty || string.IsNullOrWhiteSpace(request.Code))
            return Results.Ok(new { succeeded = false, code = "invalid_request", message = "کد تأیید پیامکی را وارد کنید" });
        try
        {
            using var client = UamsDirectClient(factory, cfg);
            var payload = new { challengeId = request.ChallengeId, code = request.Code.Trim() };
            using var content = new StringContent(JsonSerializer.Serialize(payload, ApiJson.Options), Encoding.UTF8, "application/json");
            using var response = await client.PostAsync("api/v1/integration/login/otp", content, ct);
            var root = await ReadUamsJsonAsync(response, ct);
            return await CompleteDirectAsync(ctx, root, tokens);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException)
        {
            return Results.Json(new { succeeded = false, code = "uams_unavailable", message = "سرویس هویت UAMS در دسترس نیست" }, statusCode: 503);
        }
    }

    private static async Task<IResult> CompleteDirectAsync(HttpContext ctx, JsonElement root, BffTokenStore tokens)
    {
        var succeeded = root.TryGetProperty("succeeded", out var okNode) && okNode.ValueKind == JsonValueKind.True;
        var result = new Dictionary<string, object?>();
        foreach (var key in new[] { "succeeded", "code", "message", "requiresTwoFactor", "challengeId", "challengeExpiresAtUtc", "waitSeconds", "accessDenied", "activityTitle" })
        {
            if (root.TryGetProperty(key, out var value)) result[key] = value.ValueKind == JsonValueKind.Null ? null : value.Clone();
        }
        if (root.TryGetProperty("captcha", out var captcha) && captcha.ValueKind != JsonValueKind.Null) result["captcha"] = captcha.Clone();
        if (!succeeded) return Results.Ok(result);

        var accessToken = root.TryGetProperty("accessToken", out var tokenNode) ? tokenNode.GetString() : null;
        var sidText = root.TryGetProperty("sessionId", out var sidNode) ? sidNode.GetString() : null;
        if (string.IsNullOrWhiteSpace(accessToken) || !Guid.TryParse(sidText, out var sid) || !root.TryGetProperty("user", out var user) || user.ValueKind != JsonValueKind.Object)
            return Results.Json(new { succeeded = false, code = "invalid_upstream", message = "پاسخ سرویس هویت معتبر نیست" }, statusCode: 502);

        var userId = user.TryGetProperty("id", out var idNode) ? idNode.GetString() ?? "" : "";
        var username = user.TryGetProperty("username", out var unNode) ? unNode.GetString() ?? "" : "";
        var displayName = user.TryGetProperty("displayName", out var dnNode) ? dnNode.GetString() ?? username : username;
        var expiresAt = root.TryGetProperty("expiresAtUtc", out var expNode) && expNode.TryGetDateTime(out var parsedExp) ? parsedExp.ToUniversalTime() : DateTime.UtcNow.AddMinutes(50);
        tokens.Set(sid, new TokenSet(accessToken, null, expiresAt));
        var identity = new ClaimsIdentity(
        [
            new Claim("sub", userId), new Claim("sid", sid.ToString()), new Claim("preferred_username", username),
            new Claim("name", displayName), new Claim("display_name", displayName)
        ], WebGisCookieScheme);
        await ctx.SignInAsync(WebGisCookieScheme, new ClaimsPrincipal(identity), new AuthenticationProperties
        {
            IsPersistent = false, ExpiresUtc = new DateTimeOffset(expiresAt.AddHours(7))
        });
        result["succeeded"] = true;
        result["sessionId"] = sid.ToString();
        result["user"] = new { id = userId, username, displayName };
        result.Remove("accessToken");
        return Results.Ok(result);
    }

    private static async Task<IResult> Me(HttpContext ctx, WebGisAuthz authz, WebGisDbContext db, CancellationToken ct)
    {
        var decisions = await authz.DecideAsync(WebGisAuthSetup.KnownPermissions.Where(p => p != "WebGIS.Login").Append("Login"), ct);
        var permissions = WebGisAuthSetup.KnownPermissions.ToDictionary(p => p, p => p == "WebGIS.Login" ? decisions.GetValueOrDefault("Login") : decisions.GetValueOrDefault(p));
        var activeAreas = await db.Areas.AsNoTracking().Where(a => a.IsActive).OrderBy(a => a.SortOrder).ThenBy(a => a.Title).ToListAsync(ct);
        var layers = await db.Layers.AsNoTracking().OrderBy(l => l.SortOrder).ToListAsync(ct);
        var featureDecisions = await WebGisFeatureAccess.DecideGranularAsync(authz, activeAreas, layers, WebGisFeatureAccess.Actions, ct);
        bool Can(CatalogArea area, CatalogLayer layer, string action) => featureDecisions.GetValueOrDefault(WebGisFeatureAccess.Code(area, layer, action));
        var featureAccess = (from area in activeAreas
                             from layer in layers
                             select new
                             {
                                 areaId = area.Id, areaCode = area.Code, areaTitle = area.Title,
                                 layerId = layer.Id, layerCode = layer.Code, layerTitle = layer.Title,
                                 view = Can(area, layer, "View"), create = Can(area, layer, "Create"),
                                 update = Can(area, layer, "Update"), delete = Can(area, layer, "Delete")
                             }).ToList();
        var anyView = featureAccess.Any(x => x.view);
        permissions["WebGIS.Equipment.View"] = anyView;
        permissions["WebGIS.Equipment.Create"] = featureAccess.Any(x => x.create);
        permissions["WebGIS.Equipment.Update"] = featureAccess.Any(x => x.update);
        permissions["WebGIS.Equipment.Delete"] = featureAccess.Any(x => x.delete);
        var reference = await db.ReferenceRevisions.AsNoTracking().FirstAsync(ct);
        return Results.Ok(new
        {
            userId = ctx.User.UserId(), username = ctx.User.Username(), displayName = ctx.User.DisplayName(),
            sid = ctx.User.SessionId(), permissions, featureAccess, referenceRevision = reference.CurrentRevision
        });
    }

    private static async Task<IResult> Touch(HttpContext ctx, BffTokenStore tokens, IUamsGatewayClient uams, CancellationToken ct)
    {
        var sid = ctx.User.SessionId();
        if (!tokens.TryGet(sid, out var set) || !await uams.ValidateSessionAsync(set.AccessToken, sid, ct))
            throw DomainException.Unauthorized("پایان نشست کاربری", "session_revoked");
        return Results.Ok(new { ok = true });
    }

    private static async Task<IResult> Presence(HttpContext ctx, BffTokenStore tokens, IUamsGatewayClient uams, CancellationToken ct)
    {
        var sid = ctx.User.SessionId();
        if (!tokens.TryGet(sid, out var set) || !await uams.ValidateSessionAsync(set.AccessToken, sid, ct))
            throw DomainException.Unauthorized("پایان نشست کاربری", "session_revoked");
        return Results.Ok(new { ok = true });
    }

    private static async Task<IResult> IncomingEvent(HttpContext ctx, IConfiguration configuration, IHostEnvironment environment, SessionRevocationRegistry revoked, BffTokenStore tokens,
        IHubContext<SessionHub> hub, ILoggerFactory loggerFactory, CancellationToken ct)
    {
        var logger = loggerFactory.CreateLogger("WebGis.Integration");
        using var reader = new StreamReader(ctx.Request.Body, Encoding.UTF8);
        var body = await reader.ReadToEndAsync(ct);
        var secret = configuration["Integration:UamsOutboxHmacSecret"];
        if (!string.IsNullOrWhiteSpace(secret))
        {
            var signature = ctx.Request.Headers["X-Uams-Signature"].ToString();
            if (string.IsNullOrWhiteSpace(signature) || !Crypto.FixedEquals(Crypto.Hmac(body, secret), signature))
                return Results.Problem(statusCode: 401, title: "امضای رویداد یکپارچه‌سازی معتبر نیست");
        }
        else if (!environment.IsDevelopment())
            return Results.Problem(statusCode: 503, title: "راز اشتراکی Outbox پیکربندی نشده است");
        try
        {
            using var doc = JsonDocument.Parse(body);
            var root = doc.RootElement;
            var type = GetProperty(root, "type").GetString();
            if (type == "SessionRevoked")
            {
                var payload = GetProperty(root, "payload");
                var sid = GetProperty(payload, "sessionId").GetGuid();
                var reason = GetProperty(payload, "reason").GetString() ?? "SecurityRevoked";
                var occurred = GetProperty(payload, "occurredAtUtc").GetDateTime().ToUniversalTime();
                var eventId = GetProperty(root, "eventId").GetGuid();
                revoked.Revoke(sid, eventId, reason, occurred);
                tokens.Remove(sid);
                await hub.Clients.Group(SessionHub.GroupName(sid)).SendAsync("SessionRevoked", new
                {
                    eventId, reason, reasonText = SessionRevocationRegistry.PersianReason(reason), occurredAtUtc = occurred
                }, ct);
            }
            else
            {
                logger.LogInformation("Ignored integration event type {Type} in WebGIS incoming endpoint", type);
            }
            return Results.Accepted("/api/v1/integration/events", new { accepted = true });
        }
        catch (Exception ex) when (ex is JsonException or KeyNotFoundException or InvalidOperationException or FormatException)
        {
            logger.LogWarning(ex, "Malformed incoming integration event");
            return Results.Problem(statusCode: 400, title: "بدنه رویداد یکپارچه‌سازی معتبر نیست");
        }
    }

    /// <summary>UAMS outbox envelopes may be PascalCase (older) or camelCase (current); accept both without weakening content validation.</summary>
    private static JsonElement GetProperty(JsonElement element, string name)
    {
        if (element.TryGetProperty(name, out var exact)) return exact;
        foreach (var property in element.EnumerateObject())
            if (string.Equals(property.Name, name, StringComparison.OrdinalIgnoreCase)) return property.Value;
        throw new KeyNotFoundException($"Property '{name}' was not found.");
    }
}
