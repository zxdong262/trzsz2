# trzsz2

[中文](README.cn.md) | [English](README.md)

> trzsz.js 的衍生项目，提供纯协议实现，支持 Node.js 和浏览器环境。

## 声明

**本项目基于 [Lonny Wong](https://github.com/lonnywong) 开发的 [trzsz-js](https://github.com/trzsz/trzsz.js)。**

trzsz 协议的所有原始实现功劳归 Lonny Wong 所有。这是一个衍生作品：

- 移除了原始代码库中的文件系统 (`fs`) 和浏览器特定依赖
- 专注于提供适合 Node.js 环境的纯协议实现
- 通过浏览器构建版本保持浏览器兼容性

## 从源码构建

```bash
# 克隆仓库
git clone https://github.com/zxdong262/trzsz2.git
cd trzsz2

# 安装依赖
npm install

# 构建所有格式
npm run build

# 构建特定格式
npm run build:esm    # 仅 ESM
npm run build:cjs    # 仅 CommonJS
npm run build:cjs-full  # 打包的 CommonJS
npm run build:browser  # 浏览器包
```

## 测试

```bash
# 运行单元测试
npm test

# 启动 SSH 测试环境，使用新构建的软件包验证上传和下载
docker compose -f test/integration/docker-compose.yml up -d --build --wait
TEST_HOST=127.0.0.1 TEST_PORT=24455 TEST_USER=zxd TEST_PASS=zxd TEST_KEY_PATH= npm run test:integration
docker compose -f test/integration/docker-compose.yml down

# 用固定的 4 MiB 数据测量编解码吞吐量
npm run bench

# 监视模式
npm run test:watch
```

SSH 测试会通过 SFTP 校验每个文件的大小和 SHA-256，并在两端保留使用唯一名称的测试文件。设置 `TEST_FILE_MIB=32` 可测量较大文件的传输速度。

自定义文件写入器的 `setMtime` 会在 `closeFile` 完成后执行，此时可以通过最终路径设置修改时间。需要使用打开的文件描述符时，可改为实现 `setMtimeBeforeClose`。接收方会等待回调完成后再确认时间戳。

如果 `closeFile` 会将临时下载文件移至最终路径，请实现 `abortFile`，在失败时关闭并删除临时文件。接收方会先校验文件内容，再调用发布操作。传输结束时使用 `await transfer.cleanup()` 等待尚未完成的文件释放资源。

## Web 示例

项目包含一个位于 `src/web-demo` 的网页示例，演示了在浏览器中使用 xterm.js 的用法。

```bash
# 启动服务器（用于 SSH 连接的后端）
npm run server

# 启动开发服务器（前端，支持热重载）
npm run dev:web
```

## 相关项目

- [trzsz-js](https://github.com/trzsz/trzsz.js) - Lonny Wong 开发的原始 trzsz 实现，包含文件系统支持
- [trzsz](https://github.com/trzsz/trzsz) - trzsz 主项目
- [electerm](https://github.com/electerm/electerm) - 支持 trzsz 的终端/SSH/SFTP/FTP/Serial/VNC/RDP/Spice/Telnet 客户端, 使用trzsz2实现

## 许可证

MIT
