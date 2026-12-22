using System.Diagnostics;
using System.Net.Http;
using System.Drawing;
using System.Security.Cryptography;
using System.Windows.Forms;

namespace WorldCallDownloadCenter;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();
        Application.Run(new DownloadCenterForm());
    }
}

internal sealed class DownloadCenterForm : Form
{
    private const string InstallerUrl =
        "https://github.com/AJIHAAN1202/worldcall/releases/latest/download/WorldCall-Setup.exe";
    private const string InstallerSha256Url = InstallerUrl + ".sha256";

    private static readonly HttpClient Http = new()
    {
        Timeout = Timeout.InfiniteTimeSpan
    };

    private readonly string downloadsFolder =
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
    private readonly string installerPath;
    private readonly Button downloadButton = new();
    private readonly Button openButton = new();
    private readonly Button cancelButton = new();
    private readonly ProgressBar progress = new();
    private readonly Label status = new();
    private readonly LinkLabel folderLink = new();
    private CancellationTokenSource? downloadCts;
    private bool downloaded;

    public DownloadCenterForm()
    {
        installerPath = Path.Combine(downloadsFolder, "WorldCall-Setup.exe");

        Text = "WorldCall Download Center";
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(720, 520);
        MinimumSize = new Size(650, 480);
        BackColor = Color.FromArgb(8, 13, 25);
        ForeColor = Color.FromArgb(244, 247, 255);
        Font = new Font("Segoe UI", 10F);
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        Icon = SystemIcons.Application;

        BuildInterface();
        FormClosing += (_, _) => downloadCts?.Cancel();
    }

    private void BuildInterface()
    {
        var header = new Panel
        {
            Dock = DockStyle.Top,
            Height = 94,
            BackColor = Color.FromArgb(15, 23, 40),
            Padding = new Padding(26, 18, 24, 12)
        };
        Controls.Add(header);

        var mark = new Label
        {
            Text = "W",
            Font = new Font("Segoe UI", 23F, FontStyle.Bold),
            ForeColor = Color.White,
            BackColor = Color.FromArgb(112, 101, 225),
            TextAlign = ContentAlignment.MiddleCenter,
            Location = new Point(25, 20),
            Size = new Size(52, 52)
        };
        header.Controls.Add(mark);

        var brand = new Label
        {
            Text = "WorldCall",
            Font = new Font("Segoe UI", 17F, FontStyle.Bold),
            ForeColor = Color.White,
            AutoSize = true,
            Location = new Point(92, 22)
        };
        header.Controls.Add(brand);

        var subtitle = new Label
        {
            Text = "DOWNLOAD CENTER",
            Font = new Font("Segoe UI", 8.5F, FontStyle.Bold),
            ForeColor = Color.FromArgb(151, 166, 194),
            AutoSize = true,
            Location = new Point(94, 53)
        };
        header.Controls.Add(subtitle);

        var content = new Panel
        {
            Location = new Point(34, 124),
            Size = new Size(652, 350),
            BackColor = Color.FromArgb(18, 28, 46),
            Padding = new Padding(28)
        };
        content.Paint += (_, e) =>
        {
            using var pen = new Pen(Color.FromArgb(48, 65, 94), 1);
            e.Graphics.DrawRectangle(pen, 0, 0, content.Width - 1, content.Height - 1);
        };
        Controls.Add(content);

        var eyebrow = MakeLabel("WINDOWS DESKTOP", 9F, FontStyle.Bold, Color.FromArgb(143, 229, 206));
        eyebrow.Location = new Point(30, 26);
        content.Controls.Add(eyebrow);

        var title = MakeLabel("Get WorldCall on your PC.", 25F, FontStyle.Bold, Color.White);
        title.Location = new Point(28, 54);
        content.Controls.Add(title);

        var description = MakeLabel(
            "Download the official WorldCall installer. It adds the desktop companion\nfor game detection and the floating gaming sidebar.",
            10.5F, FontStyle.Regular, Color.FromArgb(174, 188, 211));
        description.Location = new Point(31, 105);
        description.Size = new Size(570, 48);
        content.Controls.Add(description);

        downloadButton.Text = "↓   Download WorldCall";
        downloadButton.Location = new Point(30, 177);
        downloadButton.Size = new Size(590, 52);
        downloadButton.FlatStyle = FlatStyle.Flat;
        downloadButton.FlatAppearance.BorderSize = 0;
        downloadButton.BackColor = Color.FromArgb(127, 112, 239);
        downloadButton.ForeColor = Color.White;
        downloadButton.Font = new Font("Segoe UI", 11F, FontStyle.Bold);
        downloadButton.Cursor = Cursors.Hand;
        downloadButton.Click += async (_, _) => await DownloadInstallerAsync();
        content.Controls.Add(downloadButton);

        progress.Location = new Point(31, 245);
        progress.Size = new Size(588, 9);
        progress.Style = ProgressBarStyle.Continuous;
        progress.Value = 0;
        content.Controls.Add(progress);

        status.Text = "Ready. Select Download WorldCall to begin.";
        status.Location = new Point(31, 265);
        status.Size = new Size(585, 24);
        status.ForeColor = Color.FromArgb(183, 196, 218);
        status.Font = new Font("Segoe UI", 9F);
        content.Controls.Add(status);

        cancelButton.Text = "Cancel";
        cancelButton.Location = new Point(31, 302);
        cancelButton.Size = new Size(92, 32);
        cancelButton.FlatStyle = FlatStyle.Flat;
        cancelButton.FlatAppearance.BorderColor = Color.FromArgb(65, 81, 109);
        cancelButton.BackColor = Color.FromArgb(29, 42, 64);
        cancelButton.ForeColor = Color.White;
        cancelButton.Enabled = false;
        cancelButton.Click += (_, _) => downloadCts?.Cancel();
        content.Controls.Add(cancelButton);

        openButton.Text = "Open installer";
        openButton.Location = new Point(132, 302);
        openButton.Size = new Size(142, 32);
        openButton.FlatStyle = FlatStyle.Flat;
        openButton.FlatAppearance.BorderSize = 0;
        openButton.BackColor = Color.FromArgb(48, 135, 112);
        openButton.ForeColor = Color.White;
        openButton.Enabled = false;
        openButton.Click += (_, _) => OpenInstaller();
        content.Controls.Add(openButton);

        folderLink.Text = "Open Downloads folder";
        folderLink.Location = new Point(433, 310);
        folderLink.AutoSize = true;
        folderLink.LinkColor = Color.FromArgb(166, 184, 255);
        folderLink.ActiveLinkColor = Color.White;
        folderLink.LinkClicked += (_, _) => OpenDownloadsFolder();
        content.Controls.Add(folderLink);

        var footer = MakeLabel(
            "Official WorldCall release  •  Windows 10 / 11  •  64-bit",
            8.5F, FontStyle.Regular, Color.FromArgb(116, 133, 160));
        footer.Location = new Point(36, 484);
        Controls.Add(footer);
    }

    private static Label MakeLabel(string text, float size, FontStyle style, Color color) =>
        new()
        {
            Text = text,
            AutoSize = true,
            Font = new Font("Segoe UI", size, style),
            ForeColor = color
        };

    private async Task DownloadInstallerAsync()
    {
        if (downloadCts is not null) return;

        downloadCts = new CancellationTokenSource();
        var token = downloadCts.Token;
        var tempPath = installerPath + ".partial";
        downloadButton.Enabled = false;
        cancelButton.Enabled = true;
        openButton.Enabled = false;
        progress.Value = 0;
        downloaded = false;

        try
        {
            Directory.CreateDirectory(downloadsFolder);
            status.Text = "Connecting to the official WorldCall release…";

            using var response = await Http.GetAsync(
                InstallerUrl, HttpCompletionOption.ResponseHeadersRead, token);
            response.EnsureSuccessStatusCode();

            var totalBytes = response.Content.Headers.ContentLength;
            await using var input = await response.Content.ReadAsStreamAsync(token);
            await using var output = new FileStream(
                tempPath, FileMode.Create, FileAccess.Write, FileShare.None,
                81920, FileOptions.Asynchronous | FileOptions.SequentialScan);

            var buffer = new byte[81920];
            long received = 0;
            int count;
            while ((count = await input.ReadAsync(buffer, token)) > 0)
            {
                await output.WriteAsync(buffer.AsMemory(0, count), token);
                received += count;

                if (totalBytes is > 0)
                {
                    var percent = (int)Math.Clamp(received * 100L / totalBytes.Value, 0, 100);
                    progress.Value = percent;
                    status.Text = $"Downloading WorldCall… {percent}%  ({FormatBytes(received)} / {FormatBytes(totalBytes.Value)})";
                }
                else
                {
                    status.Text = $"Downloading WorldCall… {FormatBytes(received)}";
                }
            }

            await output.FlushAsync(token);
            await output.DisposeAsync();

            status.Text = "Verifying the official release checksum…";
            using var hashResponse = await Http.GetAsync(InstallerSha256Url, token);
            hashResponse.EnsureSuccessStatusCode();
            var hashText = await hashResponse.Content.ReadAsStringAsync(token);
            var expectedHash = hashText.Split(new[] { ' ', '\\t', '\\r', '\\n' }, StringSplitOptions.RemoveEmptyEntries).FirstOrDefault();
            if (expectedHash is null || expectedHash.Length != 64 || !expectedHash.All(Uri.IsHexDigit))
                throw new InvalidDataException("The official release checksum is missing or invalid.");

            await using (var verifyStream = File.OpenRead(tempPath))
            {
                var actualHash = Convert.ToHexString(await SHA256.HashDataAsync(verifyStream, token));
                if (!CryptographicOperations.FixedTimeEquals(
                    Convert.FromHexString(expectedHash), Convert.FromHexString(actualHash)))
                    throw new InvalidDataException("The installer checksum does not match the official release.");
            }

            File.Move(tempPath, installerPath, true);
            status.Text = "Verifying the Windows publisher signature…";
            if (!HasTrustedAuthenticodeSignature(installerPath))
            {
                TryDelete(installerPath);
                throw new InvalidDataException("Windows could not verify a trusted publisher signature. The installer was not opened.");
            }

            progress.Value = 100;
            downloaded = true;
            status.Text = "Checksum and trusted publisher signature verified. Ready to install.";
            openButton.Enabled = true;
            downloadButton.Text = "↓   Download again";
        }
        catch (OperationCanceledException)
        {
            status.Text = "Download cancelled.";
            TryDelete(tempPath);
        }
        catch (Exception ex)
        {
            status.Text = "Could not download WorldCall. Check your connection and try again.";
            TryDelete(tempPath);
            MessageBox.Show(
                this,
                $"The download did not complete.\n\n{ex.Message}",
                "WorldCall download",
                MessageBoxButtons.OK,
                MessageBoxIcon.Warning);
        }
        finally
        {
            cancelButton.Enabled = false;
            downloadButton.Enabled = true;
            downloadCts.Dispose();
            downloadCts = null;
        }
    }

    private static bool HasTrustedAuthenticodeSignature(string path)
    {
        var escapedPath = path.Replace("'", "''", StringComparison.Ordinal);
        var script = "$signature = Get-AuthenticodeSignature -LiteralPath '" + escapedPath +
            "'; if ($signature.Status -eq 'Valid' -and $signature.SignerCertificate) { exit 0 } else { exit 1 }";
        try
        {
            using var process = Process.Start(new ProcessStartInfo
            {
                FileName = "powershell.exe",
                Arguments = "-NoLogo -NoProfile -NonInteractive -Command \"" + script + "\"",
                UseShellExecute = false,
                CreateNoWindow = true
            });
            if (process is null) return false;
            if (!process.WaitForExit(15000))
            {
                process.Kill(true);
                return false;
            }
            return process.ExitCode == 0;
        }
        catch
        {
            return false;
        }
    }

    private void OpenInstaller()
    {
        if (!downloaded || !File.Exists(installerPath))
        {
            status.Text = "Download WorldCall first.";
            return;
        }

        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = installerPath,
                UseShellExecute = true
            });
            status.Text = "WorldCall installer opened. Follow the setup prompts.";
        }
        catch (Exception ex)
        {
            MessageBox.Show(this, ex.Message, "Could not open installer",
                MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private void OpenDownloadsFolder()
    {
        try
        {
            Directory.CreateDirectory(downloadsFolder);
            Process.Start(new ProcessStartInfo
            {
                FileName = "explorer.exe",
                Arguments = $"\"{downloadsFolder}\"",
                UseShellExecute = true
            });
        }
        catch (Exception ex)
        {
            MessageBox.Show(this, ex.Message, "Could not open Downloads",
                MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private static string FormatBytes(long bytes)
    {
        var mb = bytes / 1024d / 1024d;
        return mb >= 1024 ? $"{mb / 1024d:0.0} GB" : $"{mb:0.0} MB";
    }

    private static void TryDelete(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); }
        catch { }
    }
}
