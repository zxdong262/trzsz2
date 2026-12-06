import { TrzszTransfer, type TrzszFileWriter } from 'trzsz2'
declare const writer: TrzszFileWriter
new TrzszTransfer(() => {}).recvFiles(null, async () => writer, null)
import { TrzszTransfer as BrowserTransfer } from 'trzsz2/browser'
new BrowserTransfer(() => {})

// Existing adapters may return an incidental value when updating metadata.
const times: number[] = []
const syncWriter: TrzszFileWriter = { ...writer, setMtime: time => times.push(time) }
const asyncWriter: TrzszFileWriter = { ...writer, setMtime: async time => times.push(time) }
void [syncWriter, asyncWriter]
