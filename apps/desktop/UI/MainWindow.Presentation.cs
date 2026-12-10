using System;
using System.Windows;
using System.Windows.Media;
using System.Windows.Controls;

namespace Nmrc.Desktop;

/// <summary>Window chrome and responsive layout only; no connection or player behavior.</summary>
public partial class MainWindow
{
    private void OnMinimizeWindow(object sender, RoutedEventArgs e) => SystemCommands.MinimizeWindow(this);

    private void OnMaximizeWindow(object sender, RoutedEventArgs e)
    {
        if (WindowState == WindowState.Maximized) SystemCommands.RestoreWindow(this);
        else SystemCommands.MaximizeWindow(this);
    }

    // Close still follows the existing TrayIcon.Closing handler.
    private void OnCloseWindow(object sender, RoutedEventArgs e) => Close();

    private void OnPresentationStateChanged(object? sender, EventArgs e)
    {
        if (MaximizeGlyph is null || WindowFrame is null) return;
        bool maximized = WindowState == WindowState.Maximized;
        MaximizeGlyph.Data = (Geometry)FindResource(maximized ? "IconRestore" : "IconMaximize");
        MaximizeButton.ToolTip = maximized ? "还原窗口" : "最大化";
        System.Windows.Automation.AutomationProperties.SetName(MaximizeButton, maximized ? "还原窗口" : "最大化");
        WindowFrame.CornerRadius = new CornerRadius(maximized ? 0 : 8);
        // Native maximized windows retain an invisible resize frame outside the work area.
        WindowFrame.Margin = maximized ? new Thickness(8) : new Thickness(0);
    }

    private void OnPresentationSizeChanged(object sender, SizeChangedEventArgs e)
    {
        if (CoverBorder is null || ContentInset is null || QrFrame is null) return;
        bool compact = ActualWidth < 1000;
        SidebarColumn.Width = new GridLength(compact ? 168 : 188);
        ContentInset.Margin = new Thickness(compact ? 24 : 36, 12, compact ? 16 : 24, 24);
        double coverSize = compact ? 160 : ActualWidth > 1440 ? 256 : 208;
        CoverBorder.Width = CoverBorder.Height = coverSize;
        QrFrame.Width = QrFrame.Height = compact ? 160 : 192;
        TrackTitle.FontSize = compact ? 25 : 30;

        // Large desktop windows use a side-by-side overview instead of stretching an empty music panel.
        bool wide = ActualWidth >= 1320;
        OverviewLayout.Margin = wide ? new Thickness(0, 0, 0, 24) : new Thickness(0);
        MusicColumn.Width = new GridLength(1, GridUnitType.Star);
        OverviewGapColumn.Width = new GridLength(wide ? 32 : 0);
        OverviewInfoColumn.Width = new GridLength(wide ? 260 : 0);
        Grid.SetColumnSpan(MusicSurface, wide ? 1 : 3);
        Grid.SetRow(OverviewInfo, wide ? 0 : 1);
        Grid.SetColumn(OverviewInfo, wide ? 2 : 0);
        Grid.SetColumnSpan(OverviewInfo, wide ? 1 : 3);
        OverviewInfo.Margin = wide ? new Thickness(0) : new Thickness(0, 28, 0, 24);
        OverviewInfo.VerticalAlignment = wide ? VerticalAlignment.Center : VerticalAlignment.Stretch;
        for (int i = 1; i < OverviewInfo.ColumnDefinitions.Count; i++)
            OverviewInfo.ColumnDefinitions[i].Width = new GridLength(wide ? 0 : i == 2 ? 1 : i == 4 ? 180 : 24);
        Grid.SetColumn(VolumeSection, wide ? 0 : 4);
        Grid.SetRow(VolumeSection, wide ? 2 : 0);
        Grid.SetColumn(InfoDivider, wide ? 0 : 2);
        Grid.SetRow(InfoDivider, wide ? 1 : 0);
        InfoDivider.Height = wide ? 1 : double.NaN;
        InfoDivider.Margin = wide ? new Thickness(0, 24, 0, 24) : new Thickness(0);
    }
}
