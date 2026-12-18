// Enforces the dependency rules in docs/ARCHITECTURE.md. Change the map first, then this file.

// Allowed imports between modules, one line per arrow in the map. Modules not listed import no other module.
const arrows = {
  "apps/web": ["packages/contract", "packages/tools-api"],
  "services/call": ["services/speech", "services/brain", "services/practice", "packages/contract"],
  "services/brain": ["packages/contract"],
  "services/tools": ["packages/tools-api"],
};
const modules = [
  "apps/web",
  "services/call",
  "services/speech",
  "services/brain",
  "services/practice",
  "services/tools",
  "packages/contract",
  "packages/tools-api",
];
const anyModule = "^(apps|services|packages)/";
const sameModule = "^$1/$2/";

/** @type {import('dependency-cruiser').IConfiguration} */
export default {
  forbidden: [
    // One rule per module: only the arrows from the map. This also keeps everyone out of apps/web,
    // keeps services out of apps, and keeps the two processes (call, tools) apart.
    ...modules.map((module) => ({
      name: `arrows:${module}`,
      comment: `${module} may import only: ${(arrows[module] ?? []).join(", ") || "no other module"} (docs/ARCHITECTURE.md)`,
      severity: "error",
      from: { path: `^${module}/` },
      to: { path: anyModule, pathNot: `^(${[module, ...(arrows[module] ?? [])].join("|")})/` },
    })),
    {
      name: "not-on-map",
      comment: "This module is not on the map in docs/ARCHITECTURE.md: add it there first.",
      severity: "error",
      from: { path: "^(apps|services|packages)/([^/]+)/", pathNot: `^(${modules.join("|")})/` },
      to: { path: anyModule, pathNot: sameModule },
    },
    {
      name: "entry-only",
      comment: "Other modules import only a module's entry, src/index.ts.",
      severity: "error",
      from: { path: "^(apps|services|packages)/([^/]+)/" },
      to: { path: anyModule, pathNot: [sameModule, "^(apps|services|packages)/[^/]+/src/index\\.ts$"] },
    },
    {
      name: "no-grab-bags",
      comment: "No utils/, helpers/, common/, shared/: code belongs to the module that owns the idea.",
      severity: "error",
      from: {},
      to: { path: "/(utils|helpers|common|shared)/" },
    },
  ],
  options: {
    includeOnly: "^(apps|services|packages)/",
    exclude: { path: "/(node_modules|dist|test-results|playwright-report)/" },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "types", "default"],
      extensions: [".ts", ".tsx", ".js", ".mjs"],
    },
  },
};
