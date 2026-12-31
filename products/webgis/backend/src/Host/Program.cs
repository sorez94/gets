using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.FileProviders;
using Microsoft.EntityFrameworkCore;
using Scalar.AspNetCore;
using Serilog;
using WebGis.Host.Common;
using WebGis.Host.Data;
using WebGis.Host.Gateway;
using WebGis.Host.Modules;
using WebGis.Host.Modules.Basemap;

var builder = WebApplication.CreateBuilder(args);
builder.WebHost.ConfigureKestrel(options => options.AddServerHeader = false);
builder.Host.UseSerilog((context, services, configuration) => configuration
    .ReadFrom.Configuration(context.Configuration)
    .Enrich.FromLogContext()
    .WriteTo.Console());

var connectionString = builder.Configuration.GetConnectionString("WebGis")
    ?? throw new InvalidOperationException("ConnectionStrings:WebGis is not configured.");
if (builder.Configuration["DataProtection:KeysPath"] is { Length: > 0 } keysPath)
    builder.Services.AddDataProtection().PersistKeysToFileSystem(new DirectoryInfo(keysPath));
builder.Services.AddDbContext<WebGisDbContext>(options => options.UseNpgsql(connectionString, npgsql => npgsql.UseNetTopologySuite()));
builder.Services.AddSignalR();
builder.Services.AddOpenApi();
builder.Services.AddWebGisGateway(builder.Configuration, builder.Environment);
builder.Services.Configure<BasemapOptions>(builder.Configuration.GetSection("Basemap"));
builder.Services.AddSingleton<BasemapRegistry>();
builder.Services.AddSingleton<BasemapHttpTransport>();
builder.Services.AddSingleton<OperationalCredentialProvider>();
builder.Services.AddSingleton<BasemapUpstreamClient>();
builder.Services.AddSingleton<BasemapSettingsBuilder>();
builder.Services.AddSingleton<BasemapTileCache>();
builder.Services.AddSingleton<BasemapMetrics>();
builder.Services.AddSingleton<BasemapUpstreamGate>();
builder.Services.AddScoped<BasemapCatalogService>();
builder.Services.AddScoped<BasemapTileGateway>();
builder.Services.AddScoped<BasemapControlService>();
builder.Services.AddScoped<BasemapPrintService>();
builder.Services.AddCors(options =>
{
    var origins = builder.Configuration.GetSection("Cors:AllowedOrigins").Get<string[]>() ?? [];
    options.AddPolicy("webgis", policy =>
    {
        if (origins.Length > 0) policy.WithOrigins(origins).AllowAnyHeader().AllowAnyMethod().AllowCredentials();
    });
});
builder.Services.Configure<ForwardedHeadersOptions>(options =>
{
    options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
    foreach (var proxy in builder.Configuration.GetSection("ForwardedHeaders:KnownProxies").Get<string[]>() ?? [])
        if (System.Net.IPAddress.TryParse(proxy, out var address)) options.KnownProxies.Add(address);
});

var app = builder.Build();
var basemapRegistry = app.Services.GetRequiredService<BasemapRegistry>();
if (args.Contains("--migrate", StringComparer.OrdinalIgnoreCase))
{
    await using var scope = app.Services.CreateAsyncScope();
    await scope.ServiceProvider.GetRequiredService<WebGisDbContext>().Database.MigrateAsync();
    return;
}
if (app.Configuration.GetValue<bool>("Database:MigrateOnStartup"))
{
    await using var scope = app.Services.CreateAsyncScope();
    await scope.ServiceProvider.GetRequiredService<WebGisDbContext>().Database.MigrateAsync();
}
if (app.Configuration.GetValue("Database:SeedOnStartup", true))
{
    await Seeder.SeedAsync(app.Services);
}

app.UseForwardedHeaders();
if (!app.Environment.IsDevelopment()) app.UseHsts();
app.UseSerilogRequestLogging();
app.UseStaticFiles(new StaticFileOptions
{
    OnPrepareResponse = ctx =>
    {
        if (ctx.File.Name.EndsWith(".html", StringComparison.OrdinalIgnoreCase)) ctx.Context.Response.Headers.CacheControl = "no-store";
    }
});
var appRoot = Path.Combine(app.Environment.WebRootPath ?? Path.Combine(app.Environment.ContentRootPath, "wwwroot"), "app");
if (Directory.Exists(appRoot))
{
    // Vite emits index.html and /assets/* at the site root; serve the built app directory at "/" as well.
    app.UseStaticFiles(new StaticFileOptions
    {
        FileProvider = new PhysicalFileProvider(appRoot),
        RequestPath = "",
        OnPrepareResponse = ctx =>
        {
            if (ctx.File.Name.EndsWith(".html", StringComparison.OrdinalIgnoreCase)) ctx.Context.Response.Headers.CacheControl = "no-store";
        }
    });
}
app.UseRouting();
app.UseCors("webgis");
app.UseAuthentication();
app.UseMiddleware<ApiExceptionMiddleware>();
app.UseMiddleware<TokenRefreshMiddleware>();
app.UseMiddleware<WebGisCsrfMiddleware>();
app.UseAuthorization();

app.MapGet("/health/live", () => Results.Ok(new { status = "live" })).AllowAnonymous();
app.MapGet("/health/ready", async (WebGisDbContext db, CancellationToken ct) =>
{
    try { return await db.Database.CanConnectAsync(ct) ? Results.Ok(new { status = "ready" }) : Results.Json(new { status = "not-ready" }, statusCode: 503); }
    catch { return Results.Json(new { status = "not-ready" }, statusCode: 503); }
}).AllowAnonymous();
if (app.Environment.IsDevelopment() || app.Configuration.GetValue<bool>("Docs:Enabled"))
{
    app.MapOpenApi();
    app.MapScalarApiReference();
}

app.MapGatewayEndpoints();
app.MapCatalogEndpoints();
app.MapAreasEndpoints();
app.MapVersioningEndpoints();
app.MapProfilesEndpoints();
app.MapTemplatesEndpoints();
app.MapOperationsEndpoints();
app.MapDataExchangeEndpoints();
app.MapBasemapEndpoints();
if (app.Environment.IsDevelopment() && basemapRegistry.Options.LocalFixture.Enabled)
    app.MapBasemapFixtureEndpoints(basemapRegistry);
app.MapHub<SessionHub>("/hubs/session");

string IndexFile(IWebHostEnvironment env) => Path.Combine(env.WebRootPath ?? Path.Combine(env.ContentRootPath, "wwwroot"), "app", "index.html");
IResult ServeSpa(IWebHostEnvironment env)
{
    var index = IndexFile(env);
    return File.Exists(index) ? Results.File(index, "text/html; charset=utf-8") : Results.Text("WebGIS frontend is not built. Run npm run build in products/webgis/frontend.", "text/plain; charset=utf-8", statusCode: 503);
}
app.MapGet("/", () => Results.Redirect("/app/map"));
app.MapGet("/login", (IWebHostEnvironment env) => ServeSpa(env)).AllowAnonymous();
app.MapGet("/app/{**slug}", (IWebHostEnvironment env) => ServeSpa(env)).AllowAnonymous();

app.Run();

public partial class Program;
