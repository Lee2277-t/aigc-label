// Stand-in for the host-only `@deepseek-ai/dsh-tools` package.
//
// The plugin declares that package as an optional peer dependency: the running host
// provides it, so it is not installed next to the checkout. Without it the entry
// cannot be imported at all, which would leave the tool layer untested.
//
// The e2e runner therefore installs a module resolve hook that points the bare
// specifier here, so `index.js` is still the real file and `apply(ctx)` / every
// `execute()` body runs unchanged. What is fake is only the host's factory.
//
// Deliberately NOT reproduced: the real defineTool turns the parameter spec into
// JSON Schema and validates every call, throwing ToolArgsError before execute()
// runs. The scenarios that hand a tool a missing or wrongly typed path exist to
// prove the plugin's own input handling returns an error string instead of
// crashing — that is what protects the CLI, `./core` consumers, and any host that
// reached execute() without validating first. Host-level rejection is a separate
// concern and is not simulated here.

export function defineTool(options) {
  if (!options || typeof options !== 'object') throw new TypeError('defineTool expects an options object')
  if (typeof options.name !== 'string' || !options.name) throw new TypeError('defineTool expects a non-empty tool name')
  if (typeof options.execute !== 'function') throw new TypeError(`defineTool(${options.name}) expects an execute function`)

  return {
    name: options.name,
    description: options.description,
    parameters: options.parameters,
    output: { schema: options.output?.schema, render: options.output?.render },
    execute: (args, exec) => options.execute(args, exec),
  }
}
