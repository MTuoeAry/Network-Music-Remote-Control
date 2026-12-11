using System.Windows;

namespace Nmrc.Desktop.UI;

public partial class LicenseWindow : Window
{
    public LicenseWindow()
    {
        InitializeComponent();
        NoticeText.Text = Licenses.Read();
    }

    private void OnClose(object sender, RoutedEventArgs e) => Close();
}
