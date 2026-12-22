import { defineConfig, loadEnv } from 'vite'

const sdkPackage = '@supabase/supabase-js'
const disabledSdk = '\0anibest:disabled-supabase'

function demoWithoutSdk() {
  return {
    name: 'anibest-build-without-supabase',
    apply: 'build',
    enforce: 'pre',
    resolveId(id) { return id === sdkPackage ? disabledSdk : null },
    load(id) {
      // The unconfigured transport is never called. Fail closed if that invariant changes.
      return id === disabledSdk
        ? 'export function createClient() { throw new Error("Supabase is unavailable in this demo build."); }'
        : null
    },
  }
}

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_SUPABASE_')
  // Only fully absent settings opt into the smaller demo. Any partial or invalid configuration
  // goes through the unchanged transport, including its validation and warning.
  const unconfigured = !env.VITE_SUPABASE_URL?.trim() && !env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
  return { base: './', plugins: command === 'build' && unconfigured ? [demoWithoutSdk()] : [] }
})
