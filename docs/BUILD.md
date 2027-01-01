# 从源码构建

在 Windows 10/11 x64 上解压或克隆完整仓库，在项目根目录打开 PowerShell 7。只想体验编辑器时，直接用浏览器打开 `web/index.html` 即可。

## 准备工具

| 构建目标 | 所需工具 |
| --- | --- |
| Windows | .NET Framework 4.8 及其 64 位 C# 编译器 `csc.exe` |
| Android | JDK 22、Android SDK Build Tools 34.0.0、Android SDK Platform 35 |
| 两端通用 | PowerShell 7、`curl.exe`，首次构建需要联网下载对应依赖 |

将 `JAVA_HOME` 设为 JDK 根目录，`ANDROID_HOME` 设为 Android SDK 根目录。脚本默认查找 `build-tools\34.0.0` 和 `platforms\android-35\android.jar`。也可用 `-Jdk` 指定 JDK 根目录、`-BuildTools` 指定工具目录、`-Platform` 指定 `android.jar` 文件。应用最低运行版本为 Android 8.1（API 27）。

## 编译与安装

两端一起构建，运行以下命令。

```powershell
.\build.ps1
```

| 输出文件 | 用途 |
| --- | --- |
| `dist/ShellPanel.exe` | 直接运行的 Windows 托盘程序 |
| `dist/ShellPanel-Setup.exe` | 为当前 Windows 账户安装同一程序。与直接运行二选一 |
| `dist/ShellPanel.apk` | 复制到手机后安装，桌面图标名为 ShellPanel Open |

Windows 程序暂未做代码签名。首次构建 Android 时，脚本会生成本地预览签名文件 `local/preview.p12` 和 `local/preview.key`。若需要覆盖更新，请妥善保留这两个文件。**不要上传签名材料或将预览签名用于正式发行。** 签名不同的 APK 无法直接覆盖安装，卸载会清除应用数据。

只需其中一端时，选择相应命令。

```powershell
.\build.ps1 -Target Windows
.\build.ps1 -Target Android
```

脚本从 NuGet 获取 QRCoder，从 Maven Central 获取 ZXing Core，在 `build/deps` 下缓存依赖并校验 SHA-256。默认不下载音频驱动。只有需要把原厂 VB-CABLE 标准版 ZIP 放入 Windows 安装器时，才使用以下选项。构建过程不会运行驱动安装程序。

```powershell
.\build.ps1 -Target Windows -WithDriver
```

自行分发构建产物前，请随附 [GPLv3 正文](../LICENSE)、[许可声明](../NOTICE.md)和适用的[第三方声明](THIRD-PARTY.md)，并按 GPLv3 提供与该构建对应的源码。

## 验证

仅运行 Windows 回归用 `.\build.ps1 -Target Test`。完整回归先构建两端，安装 Node.js 22 以上、可由 Node 解析的 playwright 及 Chrome，然后运行 `.\tests\run.ps1`。该测试使用隔离的配置目录、模拟数据、真实回环 TLS 和本机只读传感器检查。它不会启动安装向导或在手机上安装应用。

新设备试用需另验相机扫码、私有网络防火墙提示、锁屏停止录音、网络切换、音频回环、驱动安装与重启、普通模式后台恢复、专用副屏自然息屏与锁屏只读预览。测试前确认签名和当前音频路由，保留恢复方式。

## 界面资源

Android 原生设置页使用仓库内的 panel-ui.ttf。常规构建直接打包，无需安装字体。中文文案变化时，可使用装有 fonttools 和 brotli 的 Python 运行 `python android/make-font.py`，用同一份 web/han.woff2 重新生成改名后的字形子集。脚本会检查原生源码中的汉字覆盖范围。其余资源由构建脚本随应用打包。

有授权的公开捐赠地址时，可在构建前为 web/index.html 中名为 shellpanel-support 的 meta 元素填写 HTTPS 地址并按 HTML 属性规则转义，默认保持空白。请勿把私人收款码、凭据或个人账户配置提交到源码。
