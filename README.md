# trzsz2

[中文](README.cn.md) | [English](README.md)

> trzsz.js's derivative project providing a pure protocol implementation for Node.js and browser environments.

## Notice

**This project is based on [trzsz-js](https://github.com/trzsz/trzsz.js) by [Lonny Wong](https://github.com/lonnywong).**

All credits for the original trzsz protocol implementation go to Lonny Wong. This is a derived work that:

- Removes file system (`fs`) and browser-specific dependencies from the original codebase
- Focuses on providing a pure protocol implementation suitable for Node.js environments
- Maintains compatibility with browser usage through the browser build

## Installation

```bash
npm install trzsz2
```

## Building from Source

```bash
# Clone the repository
git clone https://github.com/zxdong262/trzsz2.git
cd trzsz2

# Install dependencies
npm install

# Build all formats
npm run build

# Build specific format
npm run build:esm    # ESM only
npm run build:cjs    # CommonJS only
npm run build:cjs-full  # Bundled CommonJS
npm run build:browser  # Browser bundle
```

## Testing

```bash
# Run unit tests
npm test

# Start the SSH fixture and run both directions against the freshly built package
docker compose -f test/integration/docker-compose.yml up -d --build --wait
TEST_HOST=127.0.0.1 TEST_PORT=24455 TEST_USER=zxd TEST_PASS=zxd TEST_KEY_PATH= npm run test:integration
docker compose -f test/integration/docker-compose.yml down

# Measure codec throughput on a deterministic 4 MiB payload
npm run bench

# Watch mode
npm run test:watch
```

The SSH tests verify each file by size and SHA-256 over SFTP. They preserve uniquely named fixtures on both hosts. Set `TEST_FILE_MIB=32` to measure larger transfers.

For a custom file writer, `setMtime` runs after `closeFile` publishes the file. Writers that need an open descriptor can implement `setMtimeBeforeClose` instead. The receiver awaits the selected callback before acknowledging the timestamp.

If `closeFile` publishes a staged download, implement `abortFile` to close and remove the staging file on failure. The receiver verifies the checksum before publishing. Use `await transfer.cleanup()` when a transfer ends to wait for unfinished writers to release their resources.

## Web Demo

The project includes a web demo located in `src/web-demo` that demonstrates browser usage with xterm.js.

```bash
# Start the server (backend for SSH connections)
npm run server

# Start the development server (frontend with hot reload)
npm run dev:web
```

## Related Projects

- [trzsz-js](https://github.com/trzsz/trzsz.js) - Original trzsz implementation with file system support by Lonny Wong
- [trzsz](https://github.com/trzsz/trzsz) - The main trzsz project
- [electerm](https://github.com/electerm/electerm) - Terminal/SSH/SFTP/FTP/Serial/VNC/RDP/Spice/Telnet client using this lib

## License

MIT
