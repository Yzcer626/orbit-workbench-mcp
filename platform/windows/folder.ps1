# Windows PowerShell 5.1, STA. Keep all input on the desktop; stdout is only the chosen path.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.Application]::EnableVisualStyles()
$labels = ConvertFrom-Json $env:ORBIT_PICK_LABELS
if ($env:ORBIT_PICK_DIRECT -eq '1') {
    $owner = [Windows.Forms.Form]::new()
    $owner.TopMost = $true
    $owner.StartPosition = [Windows.Forms.FormStartPosition]::CenterScreen
    $owner.Width = 0
    $owner.Height = 0
    $owner.ShowInTaskbar = $false
    $picker = [Windows.Forms.FolderBrowserDialog]::new()
    try {
        $picker.Description = $labels.title
        $picker.ShowNewFolderButton = $false
        if ($env:ORBIT_PICK_INITIAL -and [IO.Directory]::Exists($env:ORBIT_PICK_INITIAL)) {
            $picker.SelectedPath = $env:ORBIT_PICK_INITIAL
        }
        if ($picker.ShowDialog($owner) -eq [Windows.Forms.DialogResult]::OK) {
            [Console]::Write($picker.SelectedPath)
        }
    } finally {
        $picker.Dispose()
        $owner.Dispose()
    }
    exit 0
}
Add-Type -AssemblyName PresentationFramework
$window = [Windows.Markup.XamlReader]::Parse(@"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        Title="Orbit" Width="552" SizeToContent="Height" ResizeMode="NoResize"
        WindowStartupLocation="CenterScreen" Topmost="True" Background="White"
        FontFamily="Segoe UI, Microsoft YaHei UI" FontSize="14" Foreground="#202135">
  <Window.Resources>
    <Style TargetType="Button">
      <Setter Property="Padding" Value="16,9"/>
      <Setter Property="MinWidth" Value="86"/>
      <Setter Property="Background" Value="White"/>
      <Setter Property="BorderBrush" Value="#DADCE6"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border Name="Surface" Background="{TemplateBinding Background}" CornerRadius="7"
                    BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="1">
              <ContentPresenter Margin="{TemplateBinding Padding}" HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Surface" Property="BorderBrush" Value="#4958A5"/></Trigger>
              <Trigger Property="IsPressed" Value="True"><Setter TargetName="Surface" Property="Opacity" Value="0.8"/></Trigger>
              <Trigger Property="IsEnabled" Value="False"><Setter TargetName="Surface" Property="Opacity" Value="0.45"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>
  <StackPanel Margin="24,20,24,22">
    <StackPanel Orientation="Horizontal" Margin="0,0,0,18">
      <Border Background="#EEF0FC" CornerRadius="9" Padding="9">
        <Path Data="M2 6 Q2 4 4 4 H9 L12 7 H20 Q22 7 22 9 V18 Q22 20 20 20 H4 Q2 20 2 18 Z M2 10 H22"
              Stroke="#4958A5" StrokeThickness="1.7" StrokeLineJoin="Round"/>
      </Border>
      <TextBlock Text="{Binding title}" FontSize="19" FontWeight="SemiBold" Margin="12,0,0,0" VerticalAlignment="Center"/>
    </StackPanel>
    <TextBlock Text="{Binding path}" FontWeight="SemiBold" Margin="0,0,0,7"/>
    <DockPanel>
      <Button Name="Browse" DockPanel.Dock="Right" Margin="8,0,0,0" Content="{Binding browse}"/>
      <Border Name="Frame" BorderThickness="1.5" BorderBrush="#4958A5" CornerRadius="7" Padding="10,0" Background="#F8F9FB">
        <Grid>
          <TextBox Name="Folder" AutomationProperties.Name="{Binding path}" TabIndex="0" Background="Transparent"
                   BorderThickness="0" VerticalContentAlignment="Center"/>
          <TextBlock Name="Placeholder" Text="{Binding placeholder}" Foreground="#656677"
                     IsHitTestVisible="False" TextTrimming="CharacterEllipsis" Margin="2,0" VerticalAlignment="Center"/>
        </Grid>
      </Border>
    </DockPanel>
    <TextBlock Name="Status" FontSize="13" MinHeight="20" Margin="0,6,0,12" TextWrapping="Wrap"/>
    <StackPanel Orientation="Horizontal" HorizontalAlignment="Right">
      <Button Name="Cancel" Content="{Binding cancel}" IsCancel="True" Margin="0,0,8,0"/>
      <Button Name="Next" Content="{Binding next}" IsEnabled="False" IsDefault="True"
              Foreground="White" Background="#4958A5" BorderBrush="#4958A5"/>
    </StackPanel>
  </StackPanel>
</Window>
"@)
$window.DataContext = $labels
$window.MaxWidth = [Windows.SystemParameters]::WorkArea.Width
$folder = $window.FindName('Folder')
$frame = $window.FindName('Frame')
$status = $window.FindName('Status')
$next = $window.FindName('Next')
$timer = [Windows.Threading.DispatcherTimer]::new()
$timer.Interval = [TimeSpan]::FromMilliseconds(350)

function Test-Folder {
    $timer.Stop()
    $path = $folder.Text.Trim() -replace '^"(.*)"$', '$1'
    $local = $path -match '^[a-z]:[\\/]'
    $next.IsEnabled = $local -and [IO.Directory]::Exists($path)
    if ($next.IsEnabled) {
        $status.Text = $labels.found
        $status.Foreground = '#196440'
        $frame.BorderBrush = '#38845D'
        return $path
    }
    if ($folder.Text.Trim()) {
        $status.Text = if ($path -match '^[\\/]{2}') { $labels.local }
                       elseif (!$local) { $labels.absolute }
                       elseif ([IO.File]::Exists($path)) { $labels.file }
                       else { $labels.missing }
        $status.Foreground = $frame.BorderBrush = '#B12E3D'
    }
}
function Submit-Folder {
    $path = Test-Folder
    if ($path) {
        $window.Tag = $path
        $window.DialogResult = $true
    }
}
$window.Add_ContentRendered({
    $window.Topmost = $false
    $null = $folder.Focus()
})
$folder.Add_TextChanged({
    $timer.Stop()
    $next.IsEnabled = $false
    $frame.BorderBrush = '#4958A5'
    $status.Text = ''
    $window.FindName('Placeholder').Visibility = if ($folder.Text) { 'Collapsed' } else { 'Visible' }
    if ($folder.Text.Trim()) { $timer.Start() }
})
$timer.Add_Tick({ $null = Test-Folder })
$cancel = $window.FindName('Cancel')
$browse = $window.FindName('Browse')
$folder.Add_LostKeyboardFocus({
    if ($_.NewFocus -ne $cancel -and $_.NewFocus -ne $browse) { $null = Test-Folder }
})
$folder.Add_KeyDown({
    if ($_.Key -eq 'Return') {
        $_.Handled = $true
        Submit-Folder
    }
})
$next.Add_Click({ Submit-Folder })
$window.FindName('Browse').Add_Click({
    $picker = [Windows.Forms.FolderBrowserDialog]::new()
    try {
        $picker.Description = $labels.title
        $picker.ShowNewFolderButton = $false
        if ($next.IsEnabled) { $picker.SelectedPath = Test-Folder }
        $handle = [Windows.Interop.WindowInteropHelper]::new($window).Handle
        $owner = [Windows.Forms.NativeWindow]::new()
        $owner.AssignHandle($handle)
        try {
            $result = $picker.ShowDialog($owner)
        } finally {
            $owner.ReleaseHandle()
        }
        if ($result -eq [Windows.Forms.DialogResult]::OK) {
            $folder.Text = $picker.SelectedPath
            Submit-Folder
        }
    } finally {
        $picker.Dispose()
    }
})
try {
    if ($window.ShowDialog()) { [Console]::Write($window.Tag) }
} finally {
    $timer.Stop()
}
