import dts from 'vite-plugin-dts'
import type { Plugin } from 'vite'

export function declarations (): Plugin {
  return dts({
    include: ['src/lib/*'],
    entryRoot: 'src/lib',
    tsconfigPath: './tsconfig.json'
  })
}
