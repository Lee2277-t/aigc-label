// One e2e scenario per process: import the real plugin entry, build a fake host
// context, run apply(ctx, config), then drive the registered tools and report what
// happened as a single JSON object on stdout.
//
//   node tests/fixtures/child-runner.mjs '{"config":{},"calls":[{"tool":"…","args":{…}}]}'
//
// Kept separate from the test file on purpose: the host's `@deepseek-ai/dsh-tools`
// is injected with a resolve hook, and a fresh process keeps each scenario's
// module state and temp-directory side effects isolated.

import module from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ENTRY = fileURLToPath(new URL('../../index.js', import.meta.url))
const STUB = fileURLToPath(new URL('./dsh-tools-stub.mjs', import.meta.url))
const RENDER_PROBE = 'e2e-render-probe'

const request = JSON.parse(process.argv[2] ?? '{}')

// `module.registerHooks` needs Node >= 22.15 / 23.5. The caller decides what to do
// when it is missing; reporting the fact beats importing a module that will throw.
function installHostStub() {
  if (typeof module.registerHooks !== 'function') return false
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@deepseek-ai/dsh-tools') {
        return { url: pathToFileURL(STUB).href, shortCircuit: true }
      }
      return nextResolve(specifier, context)
    },
  })
  return true
}

// Records what the plugin touches. The plugin only uses ctx.tools.register today,
// but a regression that starts depending on another service should show up here
// rather than fail with "undefined is not a function".
function createFakeContext() {
  const events = []
  const registered = []
  return {
    events,
    registered,
    ctx: {
      tools: {
        register(tool) {
          registered.push(tool)
          events.push(['register', tool?.name ?? null])
          return tool
        },
      },
      effect(callback) {
        events.push(['effect', typeof callback])
        return () => {}
      },
      on(name) {
        events.push(['on', name])
      },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    },
  }
}

function summarizeTool(tool) {
  let render = null
  try {
    render = tool?.output?.render?.({}, RENDER_PROBE) ?? null
  } catch (error) {
    render = { error: String(error?.message ?? error) }
  }
  const parameters = tool?.parameters && typeof tool.parameters === 'object' ? tool.parameters : {}
  return {
    name: tool?.name ?? null,
    hasExecute: typeof tool?.execute === 'function',
    hasDescription: typeof tool?.description === 'string' && tool.description.length > 0,
    parameters: Object.keys(parameters),
    required: Object.keys(parameters).filter((key) => parameters[key]?.required === true),
    outputSchema: tool?.output?.schema ?? null,
    render,
  }
}

async function collect() {
  // The shim is not optional: if it cannot be installed, loading a real
  // @deepseek-ai/dsh-tools that happens to be present would validate arguments
  // and change what these scenarios observe. Report it and let the caller skip.
  if (!installHostStub()) {
    return {
      stage: 'import',
      hostStub: false,
      error: {
        name: 'HostStubUnavailable',
        code: 'ERR_HOST_STUB_UNAVAILABLE',
        message: `module.registerHooks is unavailable on Node ${process.version}`,
      },
    }
  }
  const hostStub = true

  let plugin
  try {
    plugin = await import(pathToFileURL(ENTRY).href)
  } catch (error) {
    return {
      stage: 'import',
      hostStub,
      error: { name: error?.name ?? null, code: error?.code ?? null, message: String(error?.message ?? error) },
    }
  }

  const { ctx, registered, events } = createFakeContext()
  let applyError = null
  try {
    plugin.apply(ctx, request.config ?? {})
  } catch (error) {
    applyError = { name: error?.name ?? null, message: String(error?.message ?? error) }
  }

  const calls = []
  for (const call of request.calls ?? []) {
    const tool = registered.find((candidate) => candidate?.name === call.tool)
    if (!tool) {
      calls.push({ tool: call.tool ?? null, missing: true })
      continue
    }
    try {
      const value = await tool.execute(call.args ?? {}, {})
      calls.push({
        tool: call.tool,
        threw: null,
        type: typeof value,
        value: typeof value === 'string' ? value : JSON.stringify(value),
      })
    } catch (error) {
      calls.push({
        tool: call.tool,
        threw: { name: error?.name ?? null, message: String(error?.message ?? error) },
      })
    }
  }

  return {
    stage: 'run',
    hostStub,
    name: plugin.name ?? null,
    inject: plugin.inject ?? null,
    exports: Object.keys(plugin).sort(),
    configType: typeof plugin.Config,
    events,
    applyError,
    tools: registered.map(summarizeTool),
    calls,
  }
}

process.stdout.write(JSON.stringify(await collect()))
