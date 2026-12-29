using CPanel.AspNetCore;

var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();
app.UseCPanel();
app.MapStaticAssets();
app.MapGet("/", (HttpContext context) => new
{
    Process = Environment.ProcessId,
    context.Request.Scheme,
    Client = context.Connection.RemoteIpAddress?.ToString(),
    Workers = GetMaxWorkers(),
    Cpus = Environment.ProcessorCount,
    Headers = context.Request.Headers.Keys
});
app.MapPost("/echo", async (HttpContext context) =>
    await context.Request.Body.CopyToAsync(context.Response.Body));
app.MapGet("/async", async () =>
{
    await Task.Delay(20);
    return "ok";
});
app.Run();

static int GetMaxWorkers()
{
    ThreadPool.GetMaxThreads(out var workers, out _);
    return workers;
}
