# 第三方组件与字体

ShellPanel [自有代码的 GPLv3 授权](../NOTICE.md)不改变下列组件的许可。仓库收录了字体文件和许可文本。二维码依赖由[构建脚本](../build.ps1)在构建时下载。

## 构建依赖和字体

| 用途 | 软件和来源 | 授权 |
| --- | --- | --- |
| Windows 生成二维码 | [QRCoder 1.6.0](https://www.nuget.org/packages/QRCoder/1.6.0) | [MIT](../licenses/QRCoder-MIT.txt) |
| Android 识别二维码 | [ZXing Core 3.5.3](https://github.com/zxing/zxing/tree/zxing-3.5.3) | [Apache 2.0](../licenses/ZXing-Apache-2.0.txt) |
| 等宽数字 `web/mono.ttf` | [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) | [OFL 1.1](../licenses/OFL.txt) |
| 中文 `web/han.woff2` | [IBM Plex Sans SC](https://github.com/IBM/plex) | [OFL 1.1](../licenses/IBM-Plex-OFL.txt) |
| 时钟 `web/clock.ttf` | Ghostlit Seven | [OFL 1.1](../licenses/Ghostlit-Seven-OFL.txt) |

Android 原生界面中的 Panel UI（`android/panel-ui.ttf`）是从项目随附的 IBM Plex Sans SC 提取并改名的子集。原版权与 [OFL 1.1](../licenses/IBM-Plex-OFL.txt) 随应用保留。

## 外部监控软件

[AIDA64](https://www.aida64.com/) 提供硬件传感器数据。游戏帧率还需要 RivaTuner Statistics Server（RTSS）。两者由用户另行安装，各自的许可适用，仓库与安装器均不包含这两个程序。

## 可选音频驱动

VB-CABLE 由 VB-Audio 提供。官网为 [www.vb-cable.com](https://www.vb-cable.com/)。标准版采用 Donationware 模式，欢迎直接向原厂[捐助或购买许可](https://shop.vb-audio.com/)。专业使用需按[厂商条款](https://vb-audio.com/Services/licensing.htm)付费。在用户不能独立识别或资助原厂的组织环境中，分发方须购买相应数量的许可。

仅带驱动的安装器内含未经修改的官方标准版 ZIP，用户自选是否启动原厂向导。附加版 A+B、C+D 不在分发范围。驱动不属于 ShellPanel 源码，没有按 ShellPanel 的协议再授权。重新发布安装包前请复核当时的原厂条款。
