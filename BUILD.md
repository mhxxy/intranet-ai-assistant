# Windows 构建说明

本仓库保存客户端源码。Release 中的单文件 EXE 内嵌 Electron 运行目录、离线语音程序及模型；这些第三方二进制文件不存入 Git 仓库。

当前构建使用：

- Windows x64；.NET Framework 4.x 的 `csc.exe`
- Electron v45.5.0 Windows x64
- whisper.cpp b5907 Windows x64 的 `whisper-cli.exe` 和运行所需 DLL
- Whisper `ggml-small-q5_1.bin` 模型及其许可文本
- Microsoft Visual C++ 运行库 DLL 和许可文本

将 Electron 解压为 `runtime/`，把运行程序命名为 `NextChat.exe`；将仓库中的 `main.cjs`、`core.cjs`、`agent.cjs`、`remote.cjs`、`preload.cjs`、`speech.cjs`、`package.json`、`app.ico`、`ui/`、`使用说明.txt` 复制到 `runtime/resources/app/`。使用 `npm ci --omit=optional --ignore-scripts` 安装锁定的 `ssh2` 及其依赖，并将 `node_modules/` 复制到 `runtime/resources/app/`。将语音程序、模型和相关 DLL/许可复制到 `runtime/resources/app/speech/`，将 `docs/NextChat-LICENSE.txt` 一并放入发行包。确保第三方许可文件与运行组件一同分发。

把 **runtime 目录的内容**压成 `payload.zip`，使 ZIP 根目录直接包含 `NextChat.exe` 和 `resources/`，随后在仓库根目录执行：

```powershell
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $csc /nologo /target:winexe /platform:x64 /optimize+ /win32icon:app.ico /out:'NextChat-Offline-v1.0.1.exe' /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /resource:payload.zip,payload Launcher.cs
```

修改发行内容时必须同时更新 `package.json` 版本及 `Launcher.cs` 中的目标解压目录和 `ready` 版本标记，否则旧版已解压目录会被继续使用。构建后检查 EXE 的 `payload` 资源大小、SHA-256，并在干净的 Windows 用户环境试运行。切勿把真实 Key 或用户数据打包进 `runtime/`。
