# 从源码构建

Windows 10/11 x64，使用 PowerShell 7、.NET Framework 4.8 自带的 csc、JDK 22 和 Android SDK。设置 JAVA_HOME 和 ANDROID_HOME，安装 Android SDK Build Tools 34.0.0 与 API 35 的 android.jar（使用 aapt2 打包，最低运行版本仍为 API 27）。也可直接指定 -Jdk、-BuildTools 和 -Platform 三个路径。首次构建需联网访问 Maven Central 和 NuGet。

```powershell
.\build.ps1
.\build.ps1 -Target Windows -WithDriver
.\build.ps1 -Target Android
```

默认不下载驱动。指定 -WithDriver 会额外从厂商下载标准版压缩包用于 Windows 安装器，构建过程中不运行驱动安装。第三方包在 build/deps 下按 SHA-256 核对。构建结果位于 dist。首次 Android 构建在 local 目录生成独立预览签名材料。请限制访问，不要上传或将其用作正式发布凭据。不同签名不能直接覆盖安装。

仅运行 Windows 回归用 `.\build.ps1 -Target Test`。完整回归先构建两端，安装 Node.js 22 以上、可由 Node 解析的 playwright 及 Chrome，然后运行 `.\tests\run.ps1`。该测试使用隔离的配置目录、模拟数据、真实回环 TLS 和本机只读传感器检查。它不会启动安装向导或在手机上安装应用。

新设备试用需另验相机扫码、私有网络防火墙提示、锁屏停止录音、网络切换、音频回环、驱动安装与重启、普通模式后台恢复、专用副屏自然息屏与锁屏只读预览。测试前确认签名和当前音频路由，保留恢复方式。
