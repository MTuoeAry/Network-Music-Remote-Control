using System.Windows;
using System.Windows.Media;

namespace Nmrc.Desktop.UI;

/// <summary>Presentation replacement for MessageBox; caller decisions and side effects are unchanged.</summary>
public partial class ClientDialog : Window
{
    private readonly bool _confirmation;
    private MessageBoxResult _result;

    private ClientDialog(Window owner, string message, string title, MessageBoxButton buttons, MessageBoxImage icon)
    {
        InitializeComponent();
        Owner = owner;
        Title = title;
        Heading.Text = title;
        Message.Text = message;
        _confirmation = buttons == MessageBoxButton.YesNo;
        _result = _confirmation ? MessageBoxResult.No : MessageBoxResult.OK;
        CancelButton.Visibility = _confirmation ? Visibility.Visible : Visibility.Collapsed;
        ConfirmButton.Content = !_confirmation ? "确定" : title switch
        {
            "撤销授权" => "撤销授权",
            "清理旧授权" => "清理旧授权",
            "清理空白切换预览" => "刷新任务栏",
            "确认手机绑定" => "允许绑定",
            _ => "继续",
        };
        if (title == "确认手机绑定") CancelButton.Content = "拒绝";
        if (_confirmation && title != "确认手机绑定")
        {
            ConfirmButton.Background = (Brush)FindResource("BrushErrorMuted");
            ConfirmButton.Foreground = (Brush)FindResource("BrushError");
        }
        ConfirmButton.IsDefault = !_confirmation;
        if (_confirmation) Loaded += (_, _) => CancelButton.Focus();
        else Loaded += (_, _) => ConfirmButton.Focus();
        StatusIcon.Stroke = (Brush)FindResource(icon == MessageBoxImage.Warning ? "BrushWarning" : "BrushAccent");
        PreviewKeyDown += (_, e) =>
        {
            if (e.Key != System.Windows.Input.Key.Escape) return;
            DialogResult = false;
            e.Handled = true;
        };
    }

    public static MessageBoxResult Show(Window owner, string message, string title, MessageBoxButton buttons, MessageBoxImage icon)
    {
        var dialog = new ClientDialog(owner, message, title, buttons, icon);
        dialog.ShowDialog();
        return dialog._result;
    }

    private void OnConfirm(object sender, RoutedEventArgs e)
    {
        _result = _confirmation ? MessageBoxResult.Yes : MessageBoxResult.OK;
        DialogResult = true;
    }

    private void OnCancel(object sender, RoutedEventArgs e) => DialogResult = false;
}
