using System.Collections.Concurrent;
using System.Net.Http.Headers;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Caching.Memory;
using WebGis.Host.Common;
using WebGis.Host.Data;
using static WebGis.Host.Gateway.GatewayDefaults;

namespace WebGis.Host.Gateway;

public static class GatewayDefaults
{
    public const string WebGisCookieScheme = "webgis.cookie";
}

public sealed class MemoryCacheTicketStore(IMemoryCache cache) : ITicketStore
{
    public Task<string> StoreAsync(AuthenticationTicket ticket)
    {
        var key = Crypto.NewToken(24);
        return RenewAsync(key, ticket).ContinueWith(_ => key);
    }

    public Task RenewAsync(string key, AuthenticationTicket ticket)
    {
        cache.Set(key, ticket, new MemoryCacheEntryOptions { AbsoluteExpirationRelativeToNow = TimeSpan.FromHours(10), SlidingExpiration = TimeSpan.FromHours(2) });
        return Task.CompletedTask;
    }

    public Task<AuthenticationTicket?> RetrieveAsync(string key) => Task.FromResult(cache.Get<AuthenticationTicket>(key));

    public Task RemoveAsync(string key)
    {
        cache.Remove(key);
        return Task.CompletedTask;
    }
}

public sealed record TokenSet(string AccessToken, string? RefreshToken, DateTime ExpiresAtUtc);

public sealed class BffTokenStore
{
    private readonly ConcurrentDictionary<Guid, TokenSet> _tokens = new();
    public void Set(Guid sid, TokenSet set) => _tokens[sid] = set;
    public bool TryGet(Guid sid, out TokenSet set) => _tokens.TryGetValue(sid, out set!);
    public void Remove(Guid sid) => _tokens.TryRemove(sid, out _);
}

public sealed record SessionRevocation(Guid EventId, string Reason, string ReasonText, DateTime OccurredAtUtc);

public sealed class SessionRevocationRegistry
{
    private readonly ConcurrentDictionary<Guid, SessionRevocation> _revoked = new();
    public void Revoke(Guid sid, Guid eventId, string reason, DateTime occurredAtUtc) =>
        _revoked[sid] = new SessionRevocation(eventId, reason, PersianReason(reason), occurredAtUtc);
    public bool TryGet(Guid sid, out SessionRevocation revocation) => _revoked.TryGetValue(sid, out revocation!);

    public static string PersianReason(string? reason) => reason switch
    {
        "ConcurrentLogin" => "ورود هم‌زمان در دستگاه دیگر",
        "AdminTerminated" => "خاتمه نشست توسط مدیر",
        "ProfileModified" => "ویرایش مشخصات حساب",
        "PasswordChanged" => "تغییر رمز عبور",
        "AccountDeleted" => "حذف حساب کاربری",
        "Logout" => "خروج",
        "Inactivity" => "بی‌فعالیتی",
        "Expired" => "پایان اعتبار نشست",
        "SecurityRevoked" => "ابطال امنیتی",
        _ => "پایان نشست"
    };
}

public interface IUamsGatewayClient
{
    Task<Dictionary<string, bool>> CheckBatchAsync(string accessToken, IEnumerable<string> activities, CancellationToken ct = default);
    Task<bool> ValidateSessionAsync(string accessToken, Guid sid, CancellationToken ct = default);
    Task<TokenSet> RefreshAsync(string refreshToken, CancellationToken ct = default);
}

public sealed class UamsClient(HttpClient http, IConfiguration configuration, ILogger<UamsClient> logger) : IUamsGatewayClient
{
    public async Task<Dictionary<string, bool>> CheckBatchAsync(string accessToken, IEnumerable<string> activities, CancellationToken ct = default)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "api/v1/access/check-batch");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        request.Content = new StringContent(JsonSerializer.Serialize(new { activities = activities.Distinct().ToArray() }, ApiJson.Options), Encoding.UTF8, "application/json");
        using var response = await SendAsync(request, ct);
        if (response.StatusCode is System.Net.HttpStatusCode.Unauthorized)
        {
            logger.LogWarning("UAMS rejected the WebGIS bearer token on check-batch with HTTP 401");
            throw DomainException.Unauthorized("پایان نشست کاربری", "session_revoked");
        }
        if (response.StatusCode is System.Net.HttpStatusCode.Forbidden)
            throw DomainException.Forbidden("خطا در دسترسی");
        if (!response.IsSuccessStatusCode) throw new DomainException(503, "uams_unavailable", "سرویس هویت UAMS در دسترس نیست");
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
        var result = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
        foreach (var decision in doc.RootElement.GetProperty("decisions").EnumerateArray())
        {
            var code = decision.GetProperty("activity").GetString();
            if (code is not null) result[code] = decision.GetProperty("canExecute").GetBoolean();
        }
        return result;
    }

    public async Task<bool> ValidateSessionAsync(string accessToken, Guid sid, CancellationToken ct = default)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "api/v1/sessions/validate");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        request.Content = new StringContent(JsonSerializer.Serialize(new { sessionId = sid }, ApiJson.Options), Encoding.UTF8, "application/json");
        using var response = await SendAsync(request, ct);
        if (response.StatusCode is System.Net.HttpStatusCode.Unauthorized or System.Net.HttpStatusCode.Forbidden) return false;
        if (!response.IsSuccessStatusCode) throw new DomainException(503, "uams_unavailable", "سرویس هویت UAMS در دسترس نیست");
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
        return doc.RootElement.TryGetProperty("active", out var active) && active.GetBoolean();
    }

    public async Task<TokenSet> RefreshAsync(string refreshToken, CancellationToken ct = default)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "connect/token")
        {
            Content = new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"] = "refresh_token",
                ["refresh_token"] = refreshToken,
                ["client_id"] = configuration["Oidc:ClientId"] ?? "webgis-bff",
                ["client_secret"] = configuration["Oidc:ClientSecret"] ?? ""
            })
        };
        using var response = await SendAsync(request, ct);
        if (!response.IsSuccessStatusCode) throw new InvalidOperationException("UAMS token refresh failed.");
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
        var root = doc.RootElement;
        var access = root.GetProperty("access_token").GetString() ?? throw new InvalidOperationException("Missing access token.");
        var refreshed = root.TryGetProperty("refresh_token", out var rt) ? rt.GetString() : refreshToken;
        var expiresIn = root.TryGetProperty("expires_in", out var exp) && exp.TryGetInt32(out var seconds) ? seconds : 600;
        return new TokenSet(access, refreshed, DateTime.UtcNow.AddSeconds(expiresIn));
    }

    private async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        try { return await http.SendAsync(request, ct); }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { throw new DomainException(503, "uams_unavailable", "مهلت ارتباط با سرویس هویت UAMS پایان یافت"); }
        catch (HttpRequestException) { throw new DomainException(503, "uams_unavailable", "سرویس هویت UAMS در دسترس نیست"); }
    }

}

public sealed class WebGisAuthz(IHttpContextAccessor accessor, BffTokenStore tokens, IUamsGatewayClient uams)
{
    public async Task<Dictionary<string, bool>> DecideAsync(IEnumerable<string> codes, CancellationToken ct = default)
    {
        var ctx = accessor.HttpContext ?? throw DomainException.Unauthorized();
        var sid = ctx.User.SessionId();
        if (!tokens.TryGet(sid, out var set)) throw DomainException.Unauthorized("پایان نشست کاربری", "session_revoked");
        try
        {
            var list = codes.Where(c => !string.IsNullOrWhiteSpace(c)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            var result = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
            // UAMS caps check-batch requests at 200 activity codes.
            foreach (var chunk in list.Chunk(150))
            {
                var part = await uams.CheckBatchAsync(set.AccessToken, chunk, ct);
                foreach (var pair in part) result[pair.Key] = pair.Value;
            }
            return result;
        }
        catch (DomainException) { throw; }
    }

    public async Task RequireAsync(string code, CancellationToken ct = default)
    {
        var decisions = await DecideAsync([code], ct);
        if (!decisions.TryGetValue(code, out var allowed) || !allowed)
            throw DomainException.Forbidden("خطا در دسترسی: شما مجوز لازم برای این عملیات را در WebGIS ندارید");
    }

    public async Task RequireAnyAsync(CancellationToken ct = default, params string[] codes)
    {
        var decisions = await DecideAsync(codes, ct);
        if (!codes.Any(c => decisions.TryGetValue(c, out var allowed) && allowed))
            throw DomainException.Forbidden("خطا در دسترسی: شما مجوز لازم برای این عملیات را در WebGIS ندارید");
    }

    /// <summary>امور are upstream of all equipment. Access is decided by UAMS grants on each area's activity code.</summary>
    public async Task<HashSet<Guid>> AccessibleAreaIdsAsync(IEnumerable<CatalogArea> areas, CancellationToken ct = default)
    {
        var list = areas.ToList();
        if (list.Count == 0) return [];
        var decisions = await DecideAsync(list.Select(a => a.ActivityCode).Distinct(), ct);
        return list.Where(a => decisions.TryGetValue(a.ActivityCode, out var allowed) && allowed).Select(a => a.Id).ToHashSet();
    }
}

public sealed class UamsAvailabilityException : Exception;

public static class WebGisAuthSetup
{
    public static readonly string[] KnownPermissions =
    [
        "WebGIS.Map.View", "WebGIS.Map.Profiles", "WebGIS.Map.Basemaps", "WebGIS.Map.Print",
        "WebGIS.Equipment.View", "WebGIS.Equipment.Create", "WebGIS.Equipment.Update", "WebGIS.Equipment.Delete",
        "WebGIS.Versioning.EditPrivate", "WebGIS.Versioning.Reconcile", "WebGIS.Versioning.Post", "WebGIS.Templates.Execute", "WebGIS.Templates.Manage",
        "WebGIS.Reports.Run", "WebGIS.Reports.Manage",
        "WebGIS.Dashboards.View", "WebGIS.Dashboards.Manage", "WebGIS.Administration.Layers", "WebGIS.Administration.SystemProfile",
        "WebGIS.Administration.Settings", "WebGIS.Devices.Manage", "WebGIS.Overlays.Manage", "WebGIS.Field.Review", "WebGIS.Field.Import",
        "WebGIS.Login"
    ];

    public static IServiceCollection AddWebGisGateway(this IServiceCollection services, IConfiguration configuration, IHostEnvironment environment)
    {
        services.AddMemoryCache();
        services.AddSingleton<MemoryCacheTicketStore>();
        services.AddSingleton<ITicketStore>(sp => sp.GetRequiredService<MemoryCacheTicketStore>());
        services.AddSingleton<BffTokenStore>();
        services.AddSingleton<SessionRevocationRegistry>();
        services.AddHttpContextAccessor();
        services.AddHttpClient<UamsClient>((sp, client) =>
        {
            var cfg = sp.GetRequiredService<IConfiguration>();
            var baseUrl = cfg["Uams:InternalBaseUrl"] is { Length: > 0 } internalUrl ? internalUrl : cfg["Oidc:Authority"] ?? "http://localhost:5080";
            client.BaseAddress = new Uri(baseUrl.TrimEnd('/') + "/");
            client.Timeout = TimeSpan.FromSeconds(12);
        });
        services.AddScoped<IUamsGatewayClient>(sp => sp.GetRequiredService<UamsClient>());
        services.AddScoped<WebGisAuthz>();
        services.AddOptions<CookieAuthenticationOptions>(WebGisCookieScheme)
            .Configure<ITicketStore>((options, store) => options.SessionStore = store);

        services.AddAuthentication(options =>
            {
                options.DefaultScheme = WebGisCookieScheme;
                options.DefaultAuthenticateScheme = WebGisCookieScheme;
                options.DefaultSignInScheme = WebGisCookieScheme;
                options.DefaultChallengeScheme = WebGisCookieScheme;
            })
            .AddCookie(WebGisCookieScheme, options =>
            {
                options.Cookie.Name = "webgis.auth";
                options.Cookie.HttpOnly = true;
                options.Cookie.SameSite = SameSiteMode.Lax;
                options.Cookie.SecurePolicy = environment.IsDevelopment() ? CookieSecurePolicy.SameAsRequest : CookieSecurePolicy.Always;
                options.LoginPath = "/login";
                options.AccessDeniedPath = "/login?reason=forbidden";
                options.ExpireTimeSpan = TimeSpan.FromHours(8);
                options.SlidingExpiration = true;
                options.Events = new CookieAuthenticationEvents
                {
                    OnRedirectToLogin = async ctx =>
                    {
                        if (ctx.Request.Path.StartsWithSegments("/api") || ctx.Request.Path.StartsWithSegments("/hubs"))
                        {
                            await ApiExceptionMiddleware.WriteProblem(ctx.HttpContext, 401, "unauthenticated", "برای استفاده از WebGIS باید از طریق UAMS وارد شوید");
                        }
                        else
                        {
                            var returnUrl = ctx.Request.PathBase + ctx.Request.Path + ctx.Request.QueryString;
                            ctx.Response.Redirect("/login?returnUrl=" + Uri.EscapeDataString(returnUrl));
                        }
                    },
                    OnRedirectToAccessDenied = async ctx =>
                        await ApiExceptionMiddleware.WriteProblem(ctx.HttpContext, 403, "forbidden", "خطا در دسترسی")
                };
            });
        services.AddAuthorization();
        return services;
    }
}

public sealed class TokenRefreshMiddleware(RequestDelegate next, ILogger<TokenRefreshMiddleware> logger)
{
    public async Task InvokeAsync(HttpContext ctx, BffTokenStore tokens, SessionRevocationRegistry revoked, IUamsGatewayClient uams)
    {
        if (ctx.User.Identity?.IsAuthenticated == true && Guid.TryParse(ctx.User.FindFirst("sid")?.Value, out var sid))
        {
            async Task FailAsync(string code, string detail)
            {
                tokens.Remove(sid);
                await ctx.SignOutAsync(WebGisCookieScheme);
                if (ctx.Request.Path.StartsWithSegments("/api") || ctx.Request.Path.StartsWithSegments("/hubs"))
                    await ApiExceptionMiddleware.WriteProblem(ctx, 401, code, detail);
                else
                    ctx.Response.Redirect("/login?reason=session-ended");
            }
            if (revoked.TryGet(sid, out _))
            {
                await FailAsync("session_revoked", "پایان نشست کاربری");
                return;
            }
            if (!tokens.TryGet(sid, out var set))
            {
                await FailAsync("session_revoked", "پایان نشست کاربری");
                return;
            }
            if (set.ExpiresAtUtc <= DateTime.UtcNow.AddSeconds(45))
            {
                if (string.IsNullOrWhiteSpace(set.RefreshToken))
                {
                    // Direct UAMS integration sessions issue short-lived bearer tokens without a refresh token;
                    // UAMS validates the token on every authorization call and returns 401 once it expires.
                    await next(ctx);
                    return;
                }
                try
                {
                    var refreshed = await uams.RefreshAsync(set.RefreshToken, ctx.RequestAborted);
                    tokens.Set(sid, refreshed);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    logger.LogWarning("WebGIS token refresh failed for session {Sid}", sid);
                    await FailAsync("session_revoked", "پایان نشست کاربری");
                    return;
                }
            }
        }
        await next(ctx);
    }
}

public sealed class WebGisCsrfMiddleware(RequestDelegate next)
{
    public const string CookieName = "webgis_csrf";
    public const string HeaderName = "X-CSRF-Token";
    private static readonly HashSet<string> SafeMethods = new(StringComparer.OrdinalIgnoreCase) { "GET", "HEAD", "OPTIONS", "TRACE" };
    public async Task InvokeAsync(HttpContext ctx)
    {
        if (ctx.User.Identity?.IsAuthenticated == true && ctx.Request.Path.StartsWithSegments("/api/v1") &&
            !ctx.Request.Path.StartsWithSegments("/api/v1/integration") && !SafeMethods.Contains(ctx.Request.Method))
        {
            var cookie = ctx.Request.Cookies[CookieName];
            var header = ctx.Request.Headers[HeaderName].ToString();
            if (string.IsNullOrEmpty(cookie) || string.IsNullOrEmpty(header) || !Crypto.FixedEquals(cookie, header))
            {
                await ApiExceptionMiddleware.WriteProblem(ctx, 403, "csrf_invalid", "خطا در دسترسی: نشانه ضدجعل درخواست معتبر نیست");
                return;
            }
        }
        await next(ctx);
    }
}

[Authorize(AuthenticationSchemes = WebGisCookieScheme)]
public sealed class SessionHub(SessionRevocationRegistry revoked, BffTokenStore tokens, IUamsGatewayClient uams) : Hub
{
    public static string GroupName(Guid sid) => $"session:{sid}";
    public override async Task OnConnectedAsync()
    {
        if (!Guid.TryParse(Context.User?.FindFirst("sid")?.Value, out var sid) || revoked.TryGet(sid, out _) || !tokens.TryGet(sid, out var set))
        {
            Context.Abort();
            return;
        }
        try
        {
            if (!await uams.ValidateSessionAsync(set.AccessToken, sid, Context.ConnectionAborted))
            {
                Context.Abort();
                return;
            }
        }
        catch (Exception) { Context.Abort(); return; }
        await Groups.AddToGroupAsync(Context.ConnectionId, GroupName(sid), Context.ConnectionAborted);
        await base.OnConnectedAsync();
    }
}
