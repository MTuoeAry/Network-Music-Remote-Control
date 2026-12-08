using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Nmrc.Desktop;

/// <summary>同一 Windows 用户的本地生命周期指令；不接受网络请求或任意命令。</summary>
internal sealed class LocalControl : IDisposable
{
    private readonly CancellationTokenSource _cts = new();
    public static string PipeName => $"Nmrc.Desktop.{Process.GetCurrentProcess().SessionId}";

    public void Start(Func<string, Task> dispatch) => _ = ListenAsync(dispatch);

    private async Task ListenAsync(Func<string, Task> dispatch)
    {
        while (!_cts.IsCancellationRequested)
        {
            try
            {
                using var pipe = new NamedPipeServerStream(PipeName, PipeDirection.InOut, 1,
                    PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                await pipe.WaitForConnectionAsync(_cts.Token);
                using var requestTimeout = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
                requestTimeout.CancelAfter(2000);
                var bytes = new byte[32];
                int count = await pipe.ReadAsync(bytes, requestTimeout.Token);
                string command = Encoding.ASCII.GetString(bytes, 0, count).Trim();
                string reply = command is "exit" or "activate" or "version" ? DesktopVersion.Current : "unsupported";
                await pipe.WriteAsync(Encoding.ASCII.GetBytes(reply), requestTimeout.Token);
                await pipe.FlushAsync(requestTimeout.Token);
                if (command is "exit" or "activate") await dispatch(command);
            }
            catch (OperationCanceledException) { }
            catch (IOException) { await Task.Delay(100); }
            catch (Exception ex) { Debug.WriteLine($"Local control: {ex.Message}"); break; }
        }
    }

    public static async Task<string?> SendAsync(string command, int timeoutMs = 2000)
    {
        try
        {
            using var timeout = new CancellationTokenSource(timeoutMs);
            using var pipe = new NamedPipeClientStream(".", PipeName, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            await pipe.ConnectAsync(timeout.Token);
            await pipe.WriteAsync(Encoding.ASCII.GetBytes(command + "\n"), timeout.Token);
            await pipe.FlushAsync(timeout.Token);
            var bytes = new byte[64];
            int count = await pipe.ReadAsync(bytes, timeout.Token);
            return Encoding.ASCII.GetString(bytes, 0, count);
        }
        catch (Exception ex) when (ex is IOException or OperationCanceledException or UnauthorizedAccessException) { return null; }
    }

    public void Dispose() { _cts.Cancel(); }
}
