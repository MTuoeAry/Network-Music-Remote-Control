using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Nmrc.Desktop;

internal static class LicenseViewChecks
{
    // Exercise the actual WPF view on an STA thread, with the application's real resources.
    public static void Run()
    {
        Exception? failure = null;
        var thread = new Thread(() =>
        {
            try
            {
                var application = new App();
                application.InitializeComponent();
                var window = new Nmrc.Desktop.UI.LicenseWindow();
                var text = (TextBox)window.FindName("NoticeText");
                if (!text.IsReadOnly || text.Text != Licenses.Read() || text.VerticalScrollBarVisibility != ScrollBarVisibility.Auto)
                    throw new Exception("License reader must show the embedded notices in a read-only scrollable view");
                var surface = (FrameworkElement)window.Content;
                surface.Measure(new Size(760, 600));
                surface.Arrange(new Rect(0, 0, 760, 600));
                surface.UpdateLayout();
                if (text.ActualWidth < 600 || text.ActualHeight < 400)
                    throw new Exception("License view has no usable reading area");
                var bitmap = new RenderTargetBitmap(760, 600, 96, 96, PixelFormats.Pbgra32);
                var backdrop = new DrawingVisual();
                using (var context = backdrop.RenderOpen()) context.DrawRectangle(window.Background, null, new Rect(0, 0, 760, 600));
                bitmap.Render(backdrop);
                bitmap.Render(surface);
                var encoder = new PngBitmapEncoder();
                encoder.Frames.Add(BitmapFrame.Create(bitmap));
                var output = Path.GetFullPath(".temp/release-hardening/license-view-render.png");
                Directory.CreateDirectory(Path.GetDirectoryName(output)!);
                using var file = File.Create(output);
                encoder.Save(file);
                window.Close();
                application.Shutdown();
            }
            catch (Exception ex) { failure = ex; }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
        if (failure is not null) throw new Exception("License WPF view failed", failure);
        Console.WriteLine("PASS: actual license view loads real theme/resources, embeds the complete text and renders with a usable reading area");
    }
}
