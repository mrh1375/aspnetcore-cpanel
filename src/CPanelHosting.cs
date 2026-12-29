using System.Net;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Hosting;

namespace CPanel.AspNetCore;

public static class CPanelHosting
{
    /// <summary>Call once after Build and before the application's middleware.</summary>
    public static void UseCPanel(this WebApplication app)
    {
        var path = app.Configuration["CPanel:SocketPath"];
        if (path is null)
            return;

        var address = "http://unix:" + path;
        if (!app.Environment.IsProduction() || !Path.IsPathFullyQualified(path) ||
            app.Configuration["urls"] != address || app.Configuration.GetSection("Kestrel:Endpoints").Exists() ||
            app.Urls.Count != 0)
            throw new InvalidOperationException("cPanel requires a single private Unix socket in Production.");

        app.Urls.Add(address);
        var lifetime = app.Lifetime;
        var workers = app.Configuration.GetValue<bool>("CPanel:WatchWorkers")
            ? new WorkerConnections(lifetime) : null;
        lifetime.ApplicationStarted.Register(() =>
        {
            if (app.Urls.Count != 1 || !app.Urls.Contains(address))
            {
                lifetime.StopApplication();
                return;
            }
            workers?.Start();
        });

        app.Use(async (context, next) =>
        {
            var request = context.Request;
            var headers = request.Headers;
            if (workers is not null && HttpMethods.IsGet(request.Method) && request.Path == "/.cpanel/worker" &&
                headers["X-CPanel-Worker"] == "1")
            {
                await workers.WatchAsync(context);
                return;
            }

            // The private socket accepts traffic only from this account's HTTPS proxy.
            request.Scheme = "https";
            context.Connection.RemoteIpAddress = IPAddress.TryParse(headers["X-CPanel-Client"].ToString(), out var ip)
                ? ip : null;
            headers.Remove("X-CPanel-Client");
            headers.Remove("X-CPanel-Worker");
            await next(context);
        });
    }

    private sealed class WorkerConnections
    {
        private readonly IHostApplicationLifetime lifetime;
        private readonly object gate = new();
        private int count;
        private bool stopping;
        private long deadline;
        private readonly Timer timer;

        public WorkerConnections(IHostApplicationLifetime lifetime)
        {
            this.lifetime = lifetime;
            timer = new Timer(CheckIdle);
            lifetime.ApplicationStopping.Register(() =>
            {
                lock (gate)
                {
                    stopping = true;
                    timer.Dispose();
                }
            });
        }

        public void Start()
        {
            lock (gate)
            {
                if (count == 0 && !stopping)
                    ScheduleStop(5000);
            }
        }

        private void ScheduleStop(int milliseconds)
        {
            deadline = Environment.TickCount64 + milliseconds;
            timer.Change(milliseconds, Timeout.Infinite);
        }

        private void CheckIdle(object? state)
        {
            lock (gate)
            {
                // A timer callback can already be queued when a new worker joins.
                if (stopping || count != 0 || Environment.TickCount64 < deadline)
                    return;
                stopping = true;
            }
            lifetime.StopApplication();
        }

        public async Task WatchAsync(HttpContext context)
        {
            lock (gate)
            {
                if (stopping)
                {
                    context.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
                    return;
                }
                timer.Change(Timeout.Infinite, Timeout.Infinite);
                count++;
            }

            try
            {
                using var disconnected = CancellationTokenSource.CreateLinkedTokenSource(
                    context.RequestAborted, lifetime.ApplicationStopping);
                context.Response.Headers["X-CPanel-Worker"] = "1";
                await context.Response.WriteAsync("ok", disconnected.Token);
                await Task.Delay(Timeout.InfiniteTimeSpan, disconnected.Token);
            }
            catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested ||
                                                     lifetime.ApplicationStopping.IsCancellationRequested)
            {
            }
            finally
            {
                lock (gate)
                {
                    if (--count == 0 && !stopping)
                        ScheduleStop(2000);
                }
            }
        }
    }
}
