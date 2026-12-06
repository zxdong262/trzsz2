import lib = require('trzsz2')
declare const writer: lib.TrzszFileWriter
new lib.TrzszTransfer(() => {}).recvFiles(null, async () => writer, null)
