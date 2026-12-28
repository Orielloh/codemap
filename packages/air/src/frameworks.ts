import type { IndexedModule, ProjectIndex } from "./project.js";

export type FrameworkId =
  | "nextjs"
  | "react"
  | "vite"
  | "express"
  | "fastify"
  | "hono"
  | "nestjs"
  | "prisma"
  | "drizzle"
  | "typescript"
  | "javascript"
  | "python"
  | "fastapi"
  | "django"
  | "flask"
  | "sqlalchemy"
  | "pydantic"
  | "go"
  | "gin"
  | "echo"
  | "fiber"
  | "chi"
  | "gorm"
  | "rust"
  | "axum"
  | "actix"
  | "rocket"
  | "tokio"
  | "sqlx"
  | "serde";

export interface DetectedFramework {
  readonly id: FrameworkId;
  readonly label: string;
  readonly kind: "frontend" | "backend" | "fullstack" | "data" | "language";
}

export interface FrameworkModuleHint {
  readonly framework: FrameworkId;
  readonly roleLabel: string;
  readonly featureSurface: boolean;
  readonly featureTitle?: string;
  readonly intentPrefix: string;
}

export interface FrameworkContext {
  readonly frameworks: readonly DetectedFramework[];
  readonly moduleHints: Readonly<Record<string, FrameworkModuleHint>>;
}

function basename(path: string) {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

function humanize(segment: string): string {
  const clean = segment
    .replace(/\.(tsx?|jsx?|mjs|cjs|py|go|rs)$/i, "")
    .replace(/^\[(\.\.\.)?(.+)\]$/, "$2");
  const words = clean
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/[-_.\s]+/)
    .filter(Boolean);
  if (!words.length) return segment;
  const upper = new Set(["api", "ui", "ux", "id", "mcp", "cli", "sql", "http", "url", "ssr"]);
  return words
    .map((w) => (upper.has(w.toLowerCase()) ? w.toUpperCase() : w[0]?.toUpperCase() + w.slice(1)))
    .join(" ");
}

function routeLabelFromPath(path: string, suffix: string): string {
  // e.g. src/app/billing/[id]/page.tsx -> "Billing Id Page", app/page.tsx -> "Home Page"
  const parts = path.split("/");
  const appIdx = parts.findIndex((p) => p === "app" || p === "pages");
  const relevant = (appIdx >= 0 ? parts.slice(appIdx + 1, -1) : parts.slice(0, -1)).filter(
    (p) => p && !p.startsWith("(") && p !== "api",
  );
  if (!relevant.length) return `Home ${suffix}`;
  return `${relevant.slice(-2).map(humanize).join(" ")} ${suffix}`;
}

/**
 * Deterministically detects active frameworks/ecosystems from declared package dependencies
 * and static repository file conventions, and assigns semantic role & feature-surface hints
 * to matching modules.
 */
export function detectFrameworks(
  index: ProjectIndex,
  packageDeps: readonly string[] = [],
): FrameworkContext {
  const deps = new Set(packageDeps.map((d) => d.toLowerCase()));
  const paths = index.modules.map((m) => m.path);
  const found = new Map<FrameworkId, DetectedFramework>();

  const add = (id: FrameworkId, label: string, kind: DetectedFramework["kind"]) => {
    if (!found.has(id)) found.set(id, { id, label, kind });
  };

  const hasNextConvention = paths.some((p) =>
    /(^|\/)app\/(.+\/)?(page|route|layout)\.[jt]sx?$/i.test(p),
  );
  if (deps.has("next") || hasNextConvention) add("nextjs", "Next.js", "fullstack");
  if (deps.has("react") || paths.some((p) => /\.[jt]sx$/i.test(p)))
    add("react", "React", "frontend");
  if (deps.has("vite")) add("vite", "Vite", "frontend");
  if (deps.has("express")) add("express", "Express", "backend");
  if (deps.has("fastify")) add("fastify", "Fastify", "backend");
  if (deps.has("hono")) add("hono", "Hono", "backend");
  if (deps.has("@nestjs/core") || paths.some((p) => /\.controller\.[jt]s$/i.test(p)))
    add("nestjs", "NestJS", "backend");
  if (deps.has("prisma") || deps.has("@prisma/client")) add("prisma", "Prisma", "data");
  if (deps.has("drizzle-orm") || paths.some((p) => /(^|\/)schema\.[jt]s$/i.test(p)))
    add("drizzle", "Drizzle", "data");

  const hasTs = paths.some((p) => /\.[cm]?tsx?$/i.test(p));
  const hasJs = paths.some((p) => /\.[cm]?jsx?$/i.test(p));
  const hasPy = paths.some((p) => /\.py$/i.test(p));
  if (hasTs) add("typescript", "TypeScript", "language");
  if (hasJs) add("javascript", "JavaScript", "language");
  if (hasPy) {
    const pyImports = new Set<string>();
    for (const mod of index.modules) {
      if (!/\.py$/i.test(mod.path)) continue;
      for (const dep of mod.dependencies) {
        const rootPkg = dep.specifier.split(".")[0]?.toLowerCase();
        if (rootPkg) pyImports.add(rootPkg);
      }
    }
    add("python", "Python", "language");
    if (deps.has("fastapi") || pyImports.has("fastapi")) add("fastapi", "FastAPI", "backend");
    if (deps.has("django") || pyImports.has("django")) add("django", "Django", "fullstack");
    if (deps.has("flask") || pyImports.has("flask")) add("flask", "Flask", "backend");
    if (deps.has("sqlalchemy") || pyImports.has("sqlalchemy"))
      add("sqlalchemy", "SQLAlchemy", "data");
    if (deps.has("pydantic") || pyImports.has("pydantic")) add("pydantic", "Pydantic", "data");
  }

  const hasGo = paths.some((p) => /\.go$/i.test(p));
  if (hasGo) {
    const goImports = new Set<string>();
    for (const mod of index.modules) {
      if (!/\.go$/i.test(mod.path)) continue;
      for (const dep of mod.dependencies) goImports.add(dep.specifier.toLowerCase());
    }
    const hasGoPkg = (needle: string) => [...deps, ...goImports].some((s) => s.includes(needle));
    add("go", "Go", "language");
    if (hasGoPkg("gin-gonic/gin")) add("gin", "Gin", "backend");
    if (hasGoPkg("labstack/echo")) add("echo", "Echo", "backend");
    if (hasGoPkg("gofiber/fiber")) add("fiber", "Fiber", "backend");
    if (hasGoPkg("go-chi/chi")) add("chi", "Chi", "backend");
    if (hasGoPkg("gorm.io/gorm")) add("gorm", "GORM", "data");
  }

  const hasRust = paths.some((p) => /\.rs$/i.test(p));
  if (hasRust) {
    const rsImports = new Set<string>();
    for (const mod of index.modules) {
      if (!/\.rs$/i.test(mod.path)) continue;
      for (const dep of mod.dependencies) {
        const rootCrate = dep.specifier.split("::")[0]?.toLowerCase();
        if (rootCrate) rsImports.add(rootCrate);
      }
    }
    add("rust", "Rust", "language");
    if (deps.has("axum") || rsImports.has("axum")) add("axum", "Axum", "backend");
    if (deps.has("actix-web") || rsImports.has("actix_web")) add("actix", "Actix", "backend");
    if (deps.has("rocket") || rsImports.has("rocket")) add("rocket", "Rocket", "backend");
    if (deps.has("tokio") || rsImports.has("tokio")) add("tokio", "Tokio", "backend");
    if (deps.has("sqlx") || rsImports.has("sqlx")) add("sqlx", "SQLx", "data");
    if (deps.has("serde") || rsImports.has("serde")) add("serde", "Serde", "data");
  }

  const moduleHints: Record<string, FrameworkModuleHint> = {};
  const isNext = found.has("nextjs");
  const isReact = found.has("react");
  const isBackend =
    found.has("express") || found.has("fastify") || found.has("hono") || found.has("nestjs");

  for (const mod of index.modules) {
    const hint = classifyModule(mod, isNext, isReact, isBackend);
    if (hint) moduleHints[mod.id] = hint;
  }

  return {
    frameworks: [...found.values()],
    moduleHints,
  };
}

function classifyModule(
  mod: IndexedModule,
  isNext: boolean,
  isReact: boolean,
  isBackend: boolean,
): FrameworkModuleHint | undefined {
  const path = mod.path;
  const base = basename(path);
  if (/(^|\/)(test|tests|__tests__|spec|specs|benchmarks?)\//i.test(path)) return undefined;
  if (
    /\.(test|spec)\.[jt]sx?$/i.test(base) ||
    /^test_.*\.py$|_test\.py$/i.test(base) ||
    /_test\.go$/i.test(base)
  )
    return undefined;

  // Go conventions (Gin / Echo / Fiber / net/http / cmd)
  if (/\.go$/i.test(base)) {
    if (
      /(^|\/)(handlers?|routes?|api|http|controllers?)\/.+\.go$/i.test(path) ||
      /_handler\.go$/i.test(base)
    ) {
      const title = `${humanize(base.replace(/_handler(?:\.(?:go|rs))?$/i, ""))} API`;
      return {
        framework: "go",
        roleLabel: "HTTP Handler",
        featureSurface: true,
        featureTitle: title,
        intentPrefix: `Go HTTP handler (${title})`,
      };
    }
    if (/^main\.go$/i.test(base)) {
      const folder = path.includes("/") ? (path.split("/").at(-2) ?? "Go") : "Go";
      const title = `${humanize(folder)} Service`;
      return {
        framework: "go",
        roleLabel: "Entry Point",
        featureSurface: true,
        featureTitle: title,
        intentPrefix: `Go executable entry (${path})`,
      };
    }
    if (/(^|\/)(services?|usecases?|domain)\/.+\.go$/i.test(path) || /_service\.go$/i.test(base)) {
      return {
        framework: "go",
        roleLabel: "Service",
        featureSurface: false,
        intentPrefix: "Go domain service",
      };
    }
    if (/(^|\/)(models?|store|repo|repository|db|entities)\/.+\.go$/i.test(path)) {
      return {
        framework: "gorm",
        roleLabel: "Data Model",
        featureSurface: false,
        intentPrefix: "Go data model & storage",
      };
    }
    return undefined;
  }

  // Rust conventions (Axum / Actix / Rocket / Cargo crates)
  if (/\.rs$/i.test(base)) {
    if (base === "mod.rs") return undefined;
    if (
      /(^|\/)(handlers?|routes?|api|endpoints?)\/.+\.rs$/i.test(path) ||
      /_handler\.rs$/i.test(base)
    ) {
      const title = `${humanize(base.replace(/_handler(?:\.(?:go|rs))?$/i, ""))} API`;
      return {
        framework: "rust",
        roleLabel: "API Handler",
        featureSurface: true,
        featureTitle: title,
        intentPrefix: `Rust API handler (${title})`,
      };
    }
    if (/^main\.rs$/i.test(base)) {
      const folder =
        path
          .split("/")
          .filter((s) => s !== "src")
          .at(-2) ?? "Rust";
      const title = `${humanize(folder)} Binary`;
      return {
        framework: "rust",
        roleLabel: "Entry Point",
        featureSurface: true,
        featureTitle: title,
        intentPrefix: `Rust binary entry (${path})`,
      };
    }
    if (/^lib\.rs$/i.test(base)) {
      return {
        framework: "rust",
        roleLabel: "Crate Root",
        featureSurface: false,
        intentPrefix: "Rust library crate root",
      };
    }
    if (/(^|\/)(services?|domain|engine)\/.+\.rs$/i.test(path) || /_service\.rs$/i.test(base)) {
      return {
        framework: "rust",
        roleLabel: "Service",
        featureSurface: false,
        intentPrefix: "Rust domain service",
      };
    }
    if (/(^|\/)(models?|schema|db|repo|storage)\/.+\.rs$/i.test(path)) {
      return {
        framework: "sqlx",
        roleLabel: "Data Model",
        featureSurface: false,
        intentPrefix: "Rust data model & storage",
      };
    }
    return undefined;
  }

  // Python framework conventions (FastAPI / Django / Flask)
  if (/\.py$/i.test(base)) {
    if (base === "__init__.py") return undefined;
    if (
      /(^|\/)(routers|routes|endpoints|api)\/.+\.py$/i.test(path) ||
      /_routes?\.py$/i.test(base)
    ) {
      const title = `${humanize(base.replace(/_routes?(?:\.py)?$/i, ""))} API`;
      return {
        framework: "fastapi",
        roleLabel: "API Route",
        featureSurface: true,
        featureTitle: title,
        intentPrefix: `Python API route (${title})`,
      };
    }
    if (/^views\.py$/i.test(base) || /(^|\/)views\/.+\.py$/i.test(path)) {
      const folder = path.includes("/") ? (path.split("/").at(-2) ?? "App") : "App";
      const title = `${humanize(folder)} Views`;
      return {
        framework: "django",
        roleLabel: "View",
        featureSurface: true,
        featureTitle: title,
        intentPrefix: `Python view handler (${title})`,
      };
    }
    if (/^urls\.py$/i.test(base)) {
      return {
        framework: "django",
        roleLabel: "URL Router",
        featureSurface: true,
        featureTitle: "URL Routing",
        intentPrefix: "URL route table",
      };
    }
    if (/^(main|app|server|wsgi|asgi|manage|cli)\.py$/i.test(base)) {
      const folder = path.includes("/") ? (path.split("/").at(-2) ?? "Python") : "Python";
      const title = `${humanize(folder)} App`;
      return {
        framework: "python",
        roleLabel: "Entry Point",
        featureSurface: true,
        featureTitle: title,
        intentPrefix: `Python application entry (${base})`,
      };
    }
    if (/(^|\/)services\/.+\.py$/i.test(path) || /_service\.py$/i.test(base)) {
      return {
        framework: "python",
        roleLabel: "Service",
        featureSurface: false,
        intentPrefix: "Python domain service",
      };
    }
    if (
      /^(models|schemas|database|db)\.py$/i.test(base) ||
      /(^|\/)(models|schemas|db)\/.+\.py$/i.test(path)
    ) {
      return {
        framework: "sqlalchemy",
        roleLabel: "Data Model",
        featureSurface: false,
        intentPrefix: "Python data models & schemas",
      };
    }
    return undefined;
  }

  // Next.js App & Pages Router conventions
  if (isNext) {
    if (/(^|\/)app\/(.+\/)?page\.[jt]sx?$/i.test(path)) {
      const title = routeLabelFromPath(path, "Page");
      return {
        framework: "nextjs",
        roleLabel: "Page",
        featureSurface: true,
        featureTitle: title,
        intentPrefix: `Next.js page (${title})`,
      };
    }
    if (
      /(^|\/)app\/(.+\/)?route\.[jt]s$/i.test(path) ||
      /(^|\/)pages\/api\/.+\.[jt]s$/i.test(path)
    ) {
      const title = routeLabelFromPath(path, "API");
      return {
        framework: "nextjs",
        roleLabel: "API Route",
        featureSurface: true,
        featureTitle: title,
        intentPrefix: `API endpoint (${title})`,
      };
    }
    if (/(^|\/)app\/(.+\/)?layout\.[jt]sx?$/i.test(path)) {
      return {
        framework: "nextjs",
        roleLabel: "Layout Shell",
        featureSurface: false,
        intentPrefix: "Next.js shared layout shell",
      };
    }
    if (/^(src\/)?middleware\.[jt]s$/i.test(path)) {
      return {
        framework: "nextjs",
        roleLabel: "Middleware",
        featureSurface: true,
        featureTitle: "Request Middleware",
        intentPrefix: "Request gate middleware",
      };
    }
    if (/(^|\/)pages\/(?!_app|_document|api\/).+\.[jt]sx?$/i.test(path)) {
      const title = `${humanize(base)} Page`;
      return {
        framework: "nextjs",
        roleLabel: "Page",
        featureSurface: true,
        featureTitle: title,
        intentPrefix: `Next.js page (${title})`,
      };
    }
  }

  // Backend API conventions (Express / Fastify / Hono / NestJS)
  if (/\.controller\.[jt]s$/i.test(base) || /(^|\/)controllers\/.+\.[jt]s$/i.test(path)) {
    const title = `${humanize(base.replace(/\.controller/i, ""))} Controller`;
    return {
      framework: isBackend ? "nestjs" : "express",
      roleLabel: "Controller",
      featureSurface: true,
      featureTitle: title,
      intentPrefix: `HTTP controller (${title})`,
    };
  }
  if (
    /\.routes?\.[jt]s$/i.test(base) ||
    /\.router\.[jt]s$/i.test(base) ||
    /(^|\/)routes\/.+\.[jt]s$/i.test(path)
  ) {
    const title = `${humanize(base.replace(/\.routes?|\.router/i, ""))} Routes`;
    return {
      framework: "express",
      roleLabel: "API Route",
      featureSurface: true,
      featureTitle: title,
      intentPrefix: `API route handler (${title})`,
    };
  }
  if (/\.middleware\.[jt]s$/i.test(base) || /(^|\/)middleware\/.+\.[jt]s$/i.test(path)) {
    return {
      framework: "express",
      roleLabel: "Middleware",
      featureSurface: false,
      intentPrefix: "Request middleware",
    };
  }
  if (/\.service\.[jt]s$/i.test(base) || /(^|\/)services\/.+\.[jt]s$/i.test(path)) {
    return {
      framework: isBackend ? "nestjs" : "typescript",
      roleLabel: "Service",
      featureSurface: false,
      intentPrefix: "Domain service",
    };
  }
  if (
    /\.(model|schema|repository)\.[jt]s$/i.test(base) ||
    /(^|\/)(models|schemas|db)\/.+\.[jt]s$/i.test(path)
  ) {
    return {
      framework: "drizzle",
      roleLabel: "Data Model",
      featureSurface: false,
      intentPrefix: "Data schema & persistence",
    };
  }

  // React / Frontend conventions
  if (isReact) {
    if (/^use[A-Z].*\.[jt]sx?$/.test(base) || /(^|\/)hooks\/.+\.[jt]sx?$/i.test(path)) {
      return {
        framework: "react",
        roleLabel: "React Hook",
        featureSurface: false,
        intentPrefix: "Reusable React hook",
      };
    }
    if (/(^|\/)(screens|views|pages)\/.+\.[jt]sx?$/i.test(path)) {
      const title = `${humanize(base)} View`;
      return {
        framework: "react",
        roleLabel: "View",
        featureSurface: true,
        featureTitle: title,
        intentPrefix: `UI screen (${title})`,
      };
    }
    if (/(^|\/)(store|stores|context|state)\/.+\.[jt]sx?$/i.test(path)) {
      return {
        framework: "react",
        roleLabel: "State Store",
        featureSurface: false,
        intentPrefix: "Application state store",
      };
    }
    if (/(^|\/)components\/.+\.[jt]sx$/i.test(path)) {
      return {
        framework: "react",
        roleLabel: "UI Component",
        featureSurface: false,
        intentPrefix: "UI component",
      };
    }
  }

  return undefined;
}
