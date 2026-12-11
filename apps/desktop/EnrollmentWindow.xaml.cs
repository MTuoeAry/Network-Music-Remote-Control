using System;
using System.IO;
using System.Windows;
using Microsoft.Win32;

namespace Nmrc.Desktop;

public partial class EnrollmentWindow : Window
{
    public EnrollmentWindow() => InitializeComponent();

    private void OnImport(object sender, RoutedEventArgs e)
    {
        var picker = new OpenFileDialog
        {
            Title = "选择设备授权文件",
            Filter = "Orange Remote 设备授权 (*.json)|*.json",
            CheckFileExists = true,
            Multiselect = false,
        };
        if (picker.ShowDialog(this) != true) return;
        try
        {
            ClientConfig.ImportEnrollment(picker.FileName);
            DialogResult = true;
        }
        catch (Exception ex) when (ex is InvalidDataException or IOException or UnauthorizedAccessException or ArgumentException)
        {
            ImportError.Text = ex is InvalidDataException ? ex.Message
                : "无法导入授权文件。请检查文件和配置目录是否可读写，然后重试。";
        }
    }
}
