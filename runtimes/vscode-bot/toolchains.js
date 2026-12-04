/*
 * Toolchain detection for the friend PC.
 *
 * Given a repository root, work out which language toolchains are present and
 * how to install dependencies, build, and test. No VS Code dependency, so this
 * module is unit-testable with plain Node.
 *
 * Covered: JavaScript / TypeScript (npm, pnpm, yarn, bun), Deno, Python
 * (pip, poetry, uv, pipenv), Java / Kotlin / Scala (Maven, Gradle, sbt),
 * C# / F# / VB (.NET), Go, Rust, C / C++ (CMake, Meson, Make), Swift,
 * Dart / Flutter, PHP, Ruby, Elixir, Haskell, Zig.
 */

const fs = require("fs");
const path = require("path");

/** Directories that never hold source worth reading or scanning. */
const IGNORE_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "coverage", ".vscode", ".idea",
  ".gradle", ".next", ".nuxt", "target", "bin", "obj", "out", "vendor",
  "venv", ".venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".tox",
  "Pods", "DerivedData", ".dart_tool", "_build", "deps", ".zig-cache", "zig-out",
  "cmake-build-debug", "cmake-build-release", ".stack-work", "dist-newstyle",
]);

const SOURCE_EXTENSIONS = new Set([
  // JavaScript / TypeScript / web
  "js", "cjs", "mjs", "jsx", "ts", "mts", "cts", "tsx", "vue", "svelte",
  "html", "css", "scss", "less", "json", "jsonc",
  // JVM
  "java", "kt", "kts", "scala", "groovy", "gradle",
  // .NET
  "cs", "fs", "vb", "csproj", "fsproj", "vbproj", "sln", "props", "targets", "razor",
  // C / C++ / Objective-C
  "c", "h", "cc", "cpp", "cxx", "hpp", "hh", "hxx", "m", "mm", "cmake",
  // Other languages
  "py", "pyi", "go", "rs", "swift", "dart", "php", "rb", "ex", "exs", "erl",
  "hs", "lua", "pl", "pm", "r", "jl", "zig", "nim", "nimble",
  "clj", "cljs", "cljc", "edn", "cr", "ml", "mli", "d", "sdl",
  // Scripts, data, config, docs
  "sh", "bash", "ps1", "bat", "cmd", "sql", "proto", "graphql", "tf",
  "xml", "yml", "yaml", "toml", "ini", "cfg", "properties", "md", "txt",
]);

/** Files with no useful extension that still matter to a build. */
const SOURCE_NAMES = new Set([
  "Makefile", "makefile", "GNUmakefile", "Dockerfile", "Gemfile", "Rakefile",
  "Pipfile", "Podfile", "Jenkinsfile", "go.mod", ".env.example",
  "cpanfile", "Makefile.PL", "Build.PL", "DESCRIPTION", "dune-project", "dune",
]);

/** Generated lockfiles: large, noisy, and never edited by hand. */
const SKIP_NAMES = new Set([
  "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "composer.lock",
  "Cargo.lock", "poetry.lock", "uv.lock", "go.sum", "Gemfile.lock",
  "packages.lock.json", "Pipfile.lock", "pubspec.lock", "mix.lock",
]);

function isSourceFile(name) {
  if (SKIP_NAMES.has(name)) return false;
  if (SOURCE_NAMES.has(name)) return true;
  const ext = path.extname(name).slice(1).toLowerCase();
  return SOURCE_EXTENSIONS.has(ext);
}

/** Breadth-first search for files matching `predicate`, as posix-relative paths. */
function findFiles(root, predicate, maxDepth = 3, limit = 60) {
  const out = [];
  let level = [""];
  for (let depth = 0; depth <= maxDepth && level.length && out.length < limit; depth++) {
    const next = [];
    for (const rel of level) {
      let entries = [];
      try {
        entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
      } catch (_) {
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        const child = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (IGNORE_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
          next.push(child);
        } else if (predicate(entry.name, child)) {
          out.push(child);
          if (out.length >= limit) return out;
        }
      }
    }
    level = next;
  }
  return out;
}

function makeContext(root, platform) {
  const abs = (rel) => path.join(root, rel);
  const text = (rel) => {
    try {
      return fs.readFileSync(abs(rel), "utf8").replace(/^﻿/, "");
    } catch (_) {
      return "";
    }
  };
  let rootFiles = [];
  try {
    rootFiles = fs.readdirSync(root);
  } catch (_) { /* missing root: nothing detected */ }
  return {
    root,
    win: platform === "win32",
    rootFiles,
    has: (rel) => {
      try {
        return fs.existsSync(abs(rel));
      } catch (_) {
        return false;
      }
    },
    text,
    json: (rel) => {
      try {
        return JSON.parse(text(rel));
      } catch (_) {
        return null;
      }
    },
    find: (predicate, maxDepth, limit) => findFiles(root, predicate, maxDepth, limit),
  };
}

/* ------------------------------------------------------------------ */
/* detectors — each returns { id, label, setup[], build, test } or null */
/* ------------------------------------------------------------------ */

/** Root file, or the same file one folder down (frontend/package.json, backend/requirements.txt). */
function manifestPaths(ctx, fileName) {
  const out = [];
  if (ctx.has(fileName)) out.push(fileName);
  for (const name of ctx.rootFiles) {
    if (!name || name.startsWith(".") || IGNORE_DIRS.has(name)) continue;
    const rel = `${name}/${fileName}`;
    if (ctx.has(rel)) out.push(rel);
  }
  return out;
}

function dirOf(rel) {
  const slash = String(rel || "").lastIndexOf("/");
  return slash < 0 ? "" : rel.slice(0, slash);
}

/**
 * A dev server never exits, so it cannot be the check that ends a job.
 * `vite build` exits; bare `vite`, `npm run dev`, and `uvicorn` do not.
 */
function commandExits(command) {
  const text = String(command || "").trim();
  if (!text) return false;
  if (/\b(npm|pnpm|yarn|bun)\s+(run\s+)?dev\b/.test(text)) return false;
  if (/\b(uvicorn|gunicorn|flask\s+run|next\s+dev|react-scripts\s+start|ng\s+serve|webpack-dev-server)\b/.test(text)) return false;
  if (/(^|\s)vite(\s|$)/.test(text) && !/\b(build|preview)\b/.test(text)) return false;
  return true;
}

function detectNodeAt(ctx, rel) {
  const pkg = ctx.json(rel);
  if (!pkg || typeof pkg !== "object") return null;
  const dir = dirOf(rel);
  const pm = ctx.has(`${dir ? dir + "/" : ""}pnpm-lock.yaml`) ? "pnpm"
    : ctx.has(`${dir ? dir + "/" : ""}yarn.lock`) ? "yarn"
    : (ctx.has(`${dir ? dir + "/" : ""}bun.lockb`) || ctx.has(`${dir ? dir + "/" : ""}bun.lock`)) ? "bun"
    : "npm";
  const scripts = pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {};
  const deps = Object.assign({}, pkg.dependencies, pkg.devDependencies);
  // `npm init` writes a placeholder test script that always fails; that is not a test.
  const real = (name) => typeof scripts[name] === "string" && scripts[name].trim() !== ""
    && !/no test specified/i.test(scripts[name]);
  const rootRun = (name) => (pm === "bun" && name === "test" ? "bun run test" : name === "test" ? `${pm} test` : `${pm} run ${name}`);
  const prefixed = (args) => {
    if (!dir) return args;
    if (pm === "pnpm") return `pnpm --dir ${dir} ${args.replace(/^pnpm\s+/, "")}`;
    if (pm === "yarn") return `yarn --cwd ${dir} ${args.replace(/^yarn\s+/, "")}`;
    if (pm === "bun") return `bun --cwd ${dir} ${args.replace(/^bun\s+/, "")}`;
    return `npm --prefix ${dir} ${args.replace(/^npm\s+/, "")}`;
  };
  const typescript = ctx.has(`${dir ? dir + "/" : ""}tsconfig.json`);

  let build = "";
  if (real("build") && commandExits(scripts.build)) build = prefixed(rootRun("build"));
  else if (typescript && deps.typescript) build = dir ? `npm --prefix ${dir} exec tsc -- --noEmit` : "npx tsc --noEmit";
  else if (real("typecheck") && commandExits(scripts.typecheck)) build = prefixed(rootRun("typecheck"));

  let test = "";
  if (real("test") && commandExits(scripts.test)) test = prefixed(rootRun("test"));
  else if (real("test:unit") && commandExits(scripts["test:unit"])) test = prefixed(rootRun("test:unit"));

  return {
    id: "node",
    label: `${typescript ? "TypeScript" : "JavaScript"} (${pm}${dir ? `, ${dir}` : ""})`,
    setup: [prefixed(`${pm} install`)],
    build,
    test,
  };
}

function detectNode(ctx) {
  const found = [];
  for (const rel of manifestPaths(ctx, "package.json")) {
    const one = detectNodeAt(ctx, rel);
    if (one) found.push(one);
  }
  if (!found.length) return null;
  return found.length === 1 ? found[0] : found;
}

function detectDeno(ctx) {
  const file = ctx.has("deno.json") ? "deno.json" : ctx.has("deno.jsonc") ? "deno.jsonc" : "";
  if (!file) return null;
  const config = ctx.json(file) || {};
  const tasks = config.tasks && typeof config.tasks === "object" ? config.tasks : {};
  return {
    id: "deno",
    label: "Deno",
    setup: [],
    build: tasks.build ? "deno task build" : "",
    test: tasks.test ? "deno task test" : "deno test",
  };
}

function detectPython(ctx) {
  // A project-local virtual environment wins: Debian refuses system-wide pip installs.
  const hasVenv = ctx.has(ctx.win ? ".venv/Scripts/python.exe" : ".venv/bin/python");
  let py = hasVenv
    ? (ctx.win ? ".venv\\Scripts\\python.exe" : ".venv/bin/python")
    : (ctx.win ? "python" : "python3");
  const reqs = manifestPaths(ctx, "requirements.txt");
  const nestedPyprojects = manifestPaths(ctx, "pyproject.toml").filter((rel) => rel !== "pyproject.toml");
  const hasReq = reqs.length > 0;
  const hasPyproject = ctx.has("pyproject.toml");
  const hasSetup = ctx.has("setup.py");
  const hasPipfile = ctx.has("Pipfile");
  const rootPy = ctx.rootFiles.filter((name) => /\.py$/i.test(name));
  if (!hasReq && !hasPyproject && !nestedPyprojects.length && !hasSetup && !hasPipfile && !rootPy.length) return null;

  const pyproject = ctx.text("pyproject.toml");
  let setup = [];
  let prefix = "";
  let manager = "pip";
  if (ctx.has("uv.lock")) {
    setup = ["uv sync"];
    prefix = "uv run ";
    manager = "uv";
  } else if (ctx.has("poetry.lock") || /\[tool\.poetry\]/.test(pyproject)) {
    setup = ["poetry install"];
    prefix = "poetry run ";
    manager = "poetry";
  } else if (hasPipfile) {
    setup = ["pipenv install --dev"];
    prefix = "pipenv run ";
    manager = "pipenv";
  } else if (hasReq || nestedPyprojects.length) {
    // Debian blocks system-wide pip. Create the project venv first, then install into it.
    const venvPy = ctx.win ? ".venv\\Scripts\\python.exe" : ".venv/bin/python";
    const pipPy = !hasVenv && !ctx.win ? venvPy : py;
    if (!hasVenv && !ctx.win) setup.push("python3 -m venv .venv");
    for (const rel of reqs) setup.push(`${pipPy} -m pip install -r ${rel}`);
    for (const rel of nestedPyprojects) setup.push(`${pipPy} -m pip install -e ${dirOf(rel)}`);
    if (!hasVenv && !ctx.win) py = venvPy;
  } else if (hasPyproject || hasSetup) {
    setup = [`${py} -m pip install -e .`];
  }

  const nestedTests = ctx.rootFiles.some((name) => !name.startsWith(".") && !IGNORE_DIRS.has(name)
    && (ctx.has(`${name}/tests`) || ctx.has(`${name}/test`) || ctx.has(`${name}/conftest.py`)));
  const hasTests = ctx.has("tests") || ctx.has("test") || ctx.has("pytest.ini") || ctx.has("conftest.py")
    || nestedTests
    || /\[tool\.pytest/.test(pyproject)
    || rootPy.some((name) => /^test_.*\.py$|_test\.py$/i.test(name));

  return {
    id: "python",
    label: `Python (${manager})`,
    setup,
    build: "",
    test: hasTests ? (prefix ? `${prefix}pytest -q` : `${py} -m pytest -q`) : "",
  };
}

function detectMaven(ctx) {
  if (!ctx.has("pom.xml")) return null;
  const mvn = ctx.has("mvnw") ? (ctx.win ? "mvnw.cmd" : "sh ./mvnw") : "mvn";
  const kotlin = /kotlin/i.test(ctx.text("pom.xml"));
  return {
    id: "maven",
    label: `${kotlin ? "Kotlin" : "Java"} (Maven)`,
    setup: [],
    build: `${mvn} -q -B -DskipTests compile`,
    test: `${mvn} -q -B test`,
  };
}

function detectGradle(ctx) {
  const files = ["build.gradle.kts", "build.gradle", "settings.gradle.kts", "settings.gradle"];
  const present = files.filter((name) => ctx.has(name));
  if (!present.length) return null;
  const gradle = ctx.has("gradlew") ? (ctx.win ? "gradlew.bat" : "sh ./gradlew") : "gradle";
  const body = present.map((name) => ctx.text(name)).join("\n");
  const kotlin = /kotlin/i.test(body) || ctx.find((name) => /\.kt$/i.test(name), 6, 1).length > 0;
  return {
    id: "gradle",
    label: `${kotlin ? "Kotlin" : "Java"} (Gradle)`,
    setup: [],
    build: `${gradle} build -x test --console=plain`,
    test: `${gradle} test --console=plain`,
  };
}

function detectSbt(ctx) {
  if (!ctx.has("build.sbt")) return null;
  return { id: "sbt", label: "Scala (sbt)", setup: [], build: "sbt -batch compile", test: "sbt -batch test" };
}

function detectDotnet(ctx) {
  const isSolution = (name) => /\.(sln|slnx)$/i.test(name);
  const isProject = (name) => /\.(csproj|fsproj|vbproj)$/i.test(name);
  const projects = ctx.find((name) => isProject(name), 4);
  const rootSolutions = ctx.rootFiles.filter(isSolution).sort();
  const rootProjects = ctx.rootFiles.filter(isProject).sort();
  if (!projects.length && !rootSolutions.length) return null;

  const isTestProject = (rel) => /Microsoft\.NET\.Test\.Sdk|xunit|nunit|MSTest/i.test(ctx.text(rel));
  const testProjects = projects.filter(isTestProject);
  const language = projects.some((p) => /\.fsproj$/i.test(p)) ? "F#"
    : projects.some((p) => /\.vbproj$/i.test(p)) ? "VB" : "C#";
  const quote = (rel) => `"${rel}"`;

  // A solution or project in the root: `dotnet` finds it. More than one needs naming.
  const rootCount = rootSolutions.length + rootProjects.length;
  if (rootCount >= 1) {
    const target = rootSolutions.length === 1 && rootCount === 1 ? ""
      : rootSolutions.length ? ` ${quote(rootSolutions[0])}`
      : rootProjects.length === 1 ? "" : ` ${quote(rootProjects[0])}`;
    return {
      id: "dotnet",
      label: `${language} (.NET)`,
      setup: [`dotnet restore${target}`],
      build: `dotnet build${target} --nologo`,
      test: testProjects.length ? `dotnet test${target} --nologo` : "",
    };
  }

  // Projects only in subfolders: name them explicitly (dotnet test also builds).
  const appProjects = projects.filter((p) => !testProjects.includes(p)).slice(0, 4);
  return {
    id: "dotnet",
    label: `${language} (.NET)`,
    setup: [],
    build: testProjects.length ? "" : appProjects.map((p) => `dotnet build ${quote(p)} --nologo`).join(" && "),
    test: testProjects.slice(0, 4).map((p) => `dotnet test ${quote(p)} --nologo`).join(" && "),
  };
}

function detectGo(ctx) {
  if (!ctx.has("go.mod")) return null;
  return { id: "go", label: "Go", setup: ["go mod download"], build: "go build ./...", test: "go test ./..." };
}

function detectRust(ctx) {
  if (!ctx.has("Cargo.toml")) return null;
  return { id: "rust", label: "Rust (Cargo)", setup: ["cargo fetch"], build: "cargo build", test: "cargo test" };
}

function detectCMake(ctx) {
  if (!ctx.has("CMakeLists.txt")) return null;
  const body = ["CMakeLists.txt", "tests/CMakeLists.txt", "test/CMakeLists.txt"]
    .map((name) => ctx.text(name)).join("\n");
  const hasTests = /enable_testing|add_test\s*\(|include\s*\(\s*CTest\s*\)|gtest_discover_tests|catch_discover_tests/i.test(body);
  return {
    id: "cmake",
    label: "C/C++ (CMake)",
    setup: [],
    build: "cmake -S . -B build && cmake --build build",
    test: hasTests ? "ctest --test-dir build --output-on-failure" : "",
  };
}

function detectMeson(ctx) {
  if (!ctx.has("meson.build")) return null;
  return {
    id: "meson",
    label: "C/C++ (Meson)",
    setup: [],
    build: "meson setup build && meson compile -C build",
    test: "meson test -C build --print-errorlogs",
  };
}

function detectMake(ctx) {
  const file = ["Makefile", "makefile", "GNUmakefile"].find((name) => ctx.rootFiles.includes(name));
  if (!file) return null;
  const body = ctx.text(file);
  const target = /^test\s*:/m.test(body) ? "test" : /^check\s*:/m.test(body) ? "check" : "";
  return { id: "make", label: "Make", setup: [], build: "make", test: target ? `make ${target}` : "" };
}

function detectSwift(ctx) {
  if (!ctx.has("Package.swift")) return null;
  return {
    id: "swift",
    label: "Swift (SwiftPM)",
    setup: ["swift package resolve"],
    build: "swift build",
    test: ctx.has("Tests") ? "swift test" : "",
  };
}

function detectDart(ctx) {
  if (!ctx.has("pubspec.yaml")) return null;
  const flutter = /sdk:\s*flutter/i.test(ctx.text("pubspec.yaml"));
  const tool = flutter ? "flutter" : "dart";
  return {
    id: tool,
    label: flutter ? "Dart (Flutter)" : "Dart",
    setup: [`${tool} pub get`],
    build: `${tool} analyze`,
    test: ctx.has("test") ? `${tool} test` : "",
  };
}

function detectPhp(ctx) {
  const composer = ctx.json("composer.json");
  if (!composer || typeof composer !== "object") return null;
  const scripts = composer.scripts && typeof composer.scripts === "object" ? composer.scripts : {};
  const hasPhpunit = ctx.has("phpunit.xml") || ctx.has("phpunit.xml.dist");
  const phpunit = ctx.win ? "vendor\\bin\\phpunit" : "vendor/bin/phpunit";
  return {
    id: "php",
    label: "PHP (Composer)",
    setup: ["composer install"],
    build: "",
    test: scripts.test ? "composer test" : hasPhpunit ? phpunit : "",
  };
}

function detectRuby(ctx) {
  if (!ctx.has("Gemfile")) return null;
  const test = ctx.has("spec") ? "bundle exec rspec"
    : (ctx.has("Rakefile") && ctx.has("test")) ? "bundle exec rake test" : "";
  return { id: "ruby", label: "Ruby (Bundler)", setup: ["bundle install"], build: "", test };
}

function detectElixir(ctx) {
  if (!ctx.has("mix.exs")) return null;
  return { id: "elixir", label: "Elixir (Mix)", setup: ["mix deps.get"], build: "mix compile", test: "mix test" };
}

function detectHaskell(ctx) {
  if (ctx.has("stack.yaml")) {
    return { id: "haskell", label: "Haskell (Stack)", setup: [], build: "stack build", test: "stack test" };
  }
  if (ctx.rootFiles.some((name) => /\.cabal$/i.test(name)) || ctx.has("cabal.project")) {
    return { id: "haskell", label: "Haskell (Cabal)", setup: [], build: "cabal build", test: "cabal test" };
  }
  return null;
}

function detectZig(ctx) {
  if (!ctx.has("build.zig")) return null;
  return { id: "zig", label: "Zig", setup: [], build: "zig build", test: "zig build test" };
}

function detectClojure(ctx) {
  if (ctx.has("deps.edn")) {
    return {
      id: "clojure",
      label: "Clojure (tools.deps)",
      setup: ["clojure -P"],
      build: "",
      // Common test aliases; the project decides which exists.
      test: "clojure -M:test",
    };
  }
  if (ctx.has("project.clj")) {
    return { id: "clojure", label: "Clojure (Leiningen)", setup: ["lein deps"], build: "lein compile", test: "lein test" };
  }
  return null;
}

function detectErlang(ctx) {
  if (!ctx.has("rebar.config")) return null;
  return { id: "erlang", label: "Erlang (rebar3)", setup: ["rebar3 get-deps"], build: "rebar3 compile", test: "rebar3 eunit" };
}

function detectOCaml(ctx) {
  if (!ctx.has("dune-project")) return null;
  return { id: "ocaml", label: "OCaml (Dune)", setup: [], build: "dune build", test: "dune test" };
}

function detectCrystal(ctx) {
  if (!ctx.has("shard.yml")) return null;
  return {
    id: "crystal",
    label: "Crystal (Shards)",
    setup: ["shards install"],
    build: "shards build",
    test: ctx.has("spec") ? "crystal spec" : "",
  };
}

function detectNim(ctx) {
  const nimble = ctx.rootFiles.find((name) => /\.nimble$/i.test(name));
  if (!nimble) return null;
  const hasTests = ctx.has("tests") || /task\s+test\b/.test(ctx.text(nimble));
  return { id: "nim", label: "Nim (Nimble)", setup: ["nimble install -d -y"], build: "nimble build -y", test: hasTests ? "nimble test -y" : "" };
}

function detectJulia(ctx) {
  // Julia uses Project.toml; distinguish from other TOML manifests by its typical keys.
  if (!ctx.has("Project.toml")) return null;
  const body = ctx.text("Project.toml");
  if (!/\[deps\]|\[compat\]|^uuid\s*=|^name\s*=/m.test(body)) return null;
  const run = (expr) => `julia --project=. -e "${expr}"`;
  return {
    id: "julia",
    label: "Julia (Pkg)",
    setup: [run("using Pkg; Pkg.instantiate()")],
    build: "",
    test: ctx.has("test") ? run("using Pkg; Pkg.test()") : "",
  };
}

function detectDlang(ctx) {
  if (!ctx.has("dub.json") && !ctx.has("dub.sdl")) return null;
  return { id: "dlang", label: "D (dub)", setup: ["dub fetch --cache=local"], build: "dub build", test: "dub test" };
}

function detectPerl(ctx) {
  const hasCpanfile = ctx.has("cpanfile");
  const hasMakefilePL = ctx.has("Makefile.PL");
  const hasBuildPL = ctx.has("Build.PL");
  if (!hasCpanfile && !hasMakefilePL && !hasBuildPL) return null;
  const setup = [];
  if (hasCpanfile) setup.push("cpanm --installdeps .");
  return {
    id: "perl",
    label: "Perl",
    setup,
    build: "",
    test: ctx.has("t") ? "prove -l t" : "",
  };
}

function detectR(ctx) {
  // An R package is a DESCRIPTION file naming a Package.
  if (!ctx.has("DESCRIPTION") || !/^Package\s*:/m.test(ctx.text("DESCRIPTION"))) return null;
  return {
    id: "r",
    label: "R (package)",
    setup: ['Rscript -e "if(!requireNamespace(\'remotes\'))install.packages(\'remotes\');remotes::install_deps(dependencies=TRUE)"'],
    build: "R CMD build .",
    test: 'Rscript -e "if(requireNamespace(\'testthat\',quietly=TRUE))testthat::test_local() else devtools::test()"',
  };
}

// Order matters: the first toolchain with a build or test command drives
// verification. Specific manifests come before generic wrappers like Make.
const DETECTORS = [
  detectNode, detectDeno, detectPython, detectMaven, detectGradle, detectSbt,
  detectDotnet, detectGo, detectRust, detectCMake, detectMeson, detectSwift,
  detectDart, detectPhp, detectRuby, detectElixir, detectHaskell, detectZig,
  detectClojure, detectErlang, detectOCaml, detectCrystal, detectNim, detectJulia,
  detectDlang, detectPerl, detectR,
  detectMake,
];

/** Every toolchain found in `root`, in priority order. */
function detectToolchains(root, options = {}) {
  const ctx = makeContext(root, options.platform || process.platform);
  const found = [];
  for (const detect of DETECTORS) {
    let result = null;
    try {
      result = detect(ctx);
    } catch (_) { /* a broken manifest must not stop detection of the others */ }
    if (Array.isArray(result)) found.push(...result.filter(Boolean));
    else if (result) found.push(result);
  }
  return found;
}

/** Install commands for every toolchain present, without duplicates. */
function detectSetupCommands(root, options) {
  const seen = new Set();
  const out = [];
  for (const toolchain of detectToolchains(root, options)) {
    for (const command of toolchain.setup) {
      if (seen.has(command)) continue;
      seen.add(command);
      out.push(command);
    }
  }
  return out;
}

/** Every toolchain that has a build or a test which exits. Dev servers are left out. */
function detectVerifyPlans(root, options) {
  const plans = [];
  for (const toolchain of detectToolchains(root, options)) {
    const build = commandExits(toolchain.build) ? toolchain.build : "";
    const test = commandExits(toolchain.test) ? toolchain.test : "";
    if (!build && !test) continue;
    plans.push({ build, test, toolchain: toolchain.id, label: toolchain.label });
  }
  return plans;
}

/** Build/test commands from the first toolchain that can verify anything. */
function detectVerifyCommands(root, options) {
  const primary = detectVerifyPlans(root, options)[0];
  if (!primary) return { build: "", test: "", toolchain: "", label: "" };
  return primary;
}

function packageManagerAt(ctx, dir) {
  const base = dir ? `${dir}/` : "";
  if (ctx.has(`${base}pnpm-lock.yaml`)) return "pnpm";
  if (ctx.has(`${base}yarn.lock`)) return "yarn";
  if (ctx.has(`${base}bun.lockb`) || ctx.has(`${base}bun.lock`)) return "bun";
  return "npm";
}

function runScript(pm, dir, script) {
  if (!dir) return `${pm} run ${script}`;
  if (pm === "pnpm") return `pnpm --dir ${dir} run ${script}`;
  if (pm === "yarn") return `yarn --cwd ${dir} run ${script}`;
  if (pm === "bun") return `bun --cwd ${dir} run ${script}`;
  return `npm --prefix ${dir} run ${script}`;
}

/** A long-running script is a UI or an API, never the check that ends the job. */
function serveRole(body, dir) {
  if (/\b(vite|next\s+dev|react-scripts\s+start|ng\s+serve|webpack-dev-server|parcel)\b/.test(body)) return "ui";
  if (/\b(uvicorn|gunicorn|flask\s+run|nodemon|nest\s+start)\b/.test(body)) return "api";
  if (/^(backend|server|api)$/.test(dir)) return "api";
  return "ui";
}

function serveScore(dir, role) {
  if (role === "ui" && /^(frontend|web|client|ui)$/.test(dir)) return 50;
  if (role === "api" && /^(backend|server|api)$/.test(dir)) return 50;
  return dir ? 10 : 5;
}

function listenUrl(body, role, fallback) {
  const explicit = /--port(?:=|\s+)(\d+)/.exec(body) || /(?:^|\s)-p\s+(\d+)/.exec(body);
  if (explicit) return `http://127.0.0.1:${explicit[1]}`;
  if (fallback) return `http://127.0.0.1:${fallback}`;
  if (role !== "ui") return "";
  if (/\bnext\b/.test(body) || /react-scripts/.test(body)) return "http://127.0.0.1:3000";
  if (/\bng\s+serve\b/.test(body)) return "http://127.0.0.1:4200";
  return "http://127.0.0.1:5173";
}

function withPublicHost(command, body) {
  if (/\bvite\b/.test(body) && !/--host\b/.test(body)) return `${command} -- --host 0.0.0.0`;
  if (/\bnext\s+dev\b/.test(body) && !/--hostname\b/.test(body)) return `${command} -- --hostname 0.0.0.0`;
  return command;
}

function pythonBin(ctx) {
  if (ctx.has(ctx.win ? ".venv/Scripts/python.exe" : ".venv/bin/python")) {
    return ctx.win ? ".venv\\Scripts\\python.exe" : ".venv/bin/python";
  }
  return ctx.win ? "python" : "python3";
}

function isPythonTest(rel) {
  return /(?:^|\/)tests?\//.test(rel) || /(?:^|\/)test_/.test(rel) || /_test\.py$/.test(rel);
}

/** FastAPI, Flask, or Django app the host can leave running after the checks pass. */
function detectPythonServe(ctx) {
  const files = ctx.find((name) => name.endsWith(".py"), 4, 80);
  const found = [];
  for (const rel of files) {
    if (isPythonTest(rel)) continue;
    const body = ctx.text(rel);
    if (!body || body.length > 200_000) continue;
    const dir = dirOf(rel);
    if (/(?:^|\/)manage\.py$/.test(rel) && /django|DJANGO_SETTINGS_MODULE/.test(body)) {
      found.push({
        score: serveScore(dir, "api") + (rel.endsWith("manage.py") ? 20 : 0),
        role: "api",
        command: `${pythonBin(ctx)} ${rel} runserver 0.0.0.0:8000`,
        url: "http://127.0.0.1:8000",
        label: "Django",
      });
      continue;
    }
    const fastapi = /^\s*(\w+)\s*=\s*FastAPI\s*\(/m.exec(body);
    const flask = /^\s*(\w+)\s*=\s*Flask\s*\(/m.exec(body);
    const hit = fastapi || flask;
    if (!hit) continue;
    const mod = rel.replace(/\.py$/, "").split("/").join(".");
    const api = fastapi
      ? `${pythonBin(ctx)} -m uvicorn ${mod}:${hit[1]} --host 0.0.0.0 --port 8000`
      : `${pythonBin(ctx)} -m flask --app ${mod}:${hit[1]} run --host 0.0.0.0 --port 8000`;
    let score = serveScore(dir, "api");
    if (/(?:^|\/)main\.py$/.test(rel)) score += 20;
    else if (/(?:^|\/)app\.py$/.test(rel)) score += 10;
    found.push({
      score,
      role: "api",
      command: api,
      url: "http://127.0.0.1:8000",
      label: fastapi ? "FastAPI" : "Flask",
    });
  }
  found.sort((a, b) => b.score - a.score);
  return found[0] || null;
}

/**
 * One API and one UI to start after a green build and test.
 * These commands do not exit; they are never used as the job's check.
 */
function detectServePlans(root, options = {}) {
  const ctx = makeContext(root, options.platform || process.platform);
  const plans = [];
  for (const rel of manifestPaths(ctx, "package.json")) {
    const pkg = ctx.json(rel);
    if (!pkg || typeof pkg !== "object") continue;
    const scripts = pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {};
    const dir = dirOf(rel);
    const pm = packageManagerAt(ctx, dir);
    for (const name of ["dev", "start"]) {
      const body = typeof scripts[name] === "string" ? scripts[name].trim() : "";
      if (!body || commandExits(body)) continue;
      const role = serveRole(body, dir);
      plans.push({
        score: serveScore(dir, role) + (name === "dev" ? 1 : 0),
        role,
        command: withPublicHost(runScript(pm, dir, name), body),
        url: listenUrl(body, role, ""),
        label: dir || "app",
      });
    }
  }
  const python = detectPythonServe(ctx);
  if (python) plans.push(python);

  const chosen = [];
  for (const role of ["api", "ui"]) {
    const group = plans.filter((plan) => plan.role === role);
    group.sort((a, b) => b.score - a.score);
    if (group[0]) chosen.push(group[0]);
  }
  return chosen.map(({ role, command, url, label }) => ({ role, command, url, label }));
}

/* ------------------------------------------------------------------ */
/* missing build tools: read the failure, work out what to install     */
/* ------------------------------------------------------------------ */

// "sh: 1: mvn: not found", "bash: line 1: gradle: command not found", zsh, cmd.exe, env, Go, Java.
const NOT_FOUND_PATTERNS = [
  /(?:^|\n)\s*(?:\/bin\/)?(?:ba|z|da)?sh: (?:line )?(?:\d+: )?([\w.+-]+): (?:command )?not found/g,
  /(?:^|\n)\s*([\w.+-]+): command not found/g,
  /command not found: ([\w.+-]+)/g,
  /'([\w.+-]+)' is not recognized as an internal or external command/g,
  /env: ['‘]?([\w.+-]+)['’]?: No such file or directory/g,
  /exec: "([\w.+-]+)": executable file not found/g,
  /Cannot run program "([\w.+-]+)"/g,
];

// Failures that name no command but still mean a tool is missing.
const SIGNATURES = [
  [/No CMAKE_(?:C|CXX)_COMPILER could be found|CMAKE_(?:C|CXX)_COMPILER not set|is not able to compile a simple test program/i, "g++"],
  [/linker `cc` not found|C compiler "gcc" not found|C compiler cannot create executables/i, "gcc"],
  [/CMake was unable to find a build program|CMAKE_MAKE_PROGRAM is not set/i, "make"],
  [/JAVA_HOME is not set|JAVA_HOME environment variable is not defined|No compiler is provided in this environment|Unable to locate a Java Runtime/i, "javac"],
  [/No module named pytest/i, "pytest"],
  [/No module named pip\b/i, "pip"],
  [/externally-managed-environment/i, "python-venv"],
  [/ensurepip is not available|No module named venv\b/i, "python3-venv"],
  [/You must install or update \.NET|No \.NET SDKs were found/i, "dotnet"],
  [/unable to find ninja|ninja: (?:command )?not found/i, "ninja"],
];

/**
 * Read failed command results and name the build tools that are missing.
 * `results` is a list of { exitCode, output } (successful ones are ignored).
 */
function diagnoseMissingTools(results) {
  const found = [];
  const add = (name) => {
    const tool = String(name).replace(/\.(exe|cmd|bat)$/i, "");
    if (!/^[A-Za-z][\w.+-]{0,30}$/.test(tool)) return;
    // "zsh: command not found: cargo" — the shell reporting the error is not the missing tool.
    if (/^(sh|bash|zsh|dash|ksh|fish|env|sudo|cmd|powershell)$/i.test(tool)) return;
    if (!found.includes(tool)) found.push(tool);
  };
  for (const result of results || []) {
    if (!result || result.exitCode === 0) continue;
    const text = String(result.output || "");
    for (const pattern of NOT_FOUND_PATTERNS) {
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(text)) !== null) add(match[1]);
    }
    for (const [pattern, tool] of SIGNATURES) {
      if (pattern.test(text)) add(tool);
    }
  }
  return found;
}

// Debian / Ubuntu package(s) that provide each tool.
const DEBIAN_PACKAGES = {
  node: ["nodejs", "npm"], nodejs: ["nodejs", "npm"], npm: ["npm"], npx: ["npm"],
  python3: ["python3"], python: ["python-is-python3"], pip: ["python3-pip"], pip3: ["python3-pip"],
  pytest: ["python3-pytest"], "python3-venv": ["python3-venv"], poetry: ["python3-poetry"], pipenv: ["pipenv"],
  java: ["default-jdk"], javac: ["default-jdk"], mvn: ["maven"], gradle: ["gradle"], kotlinc: ["kotlin"],
  gcc: ["build-essential"], "g++": ["build-essential"], cc: ["build-essential"], "c++": ["build-essential"],
  make: ["build-essential"], cmake: ["cmake"], ctest: ["cmake"], meson: ["meson", "ninja-build"],
  ninja: ["ninja-build"], "pkg-config": ["pkg-config"],
  go: ["golang-go"], cargo: ["cargo"], rustc: ["rustc"],
  php: ["php-cli"], composer: ["composer"], phpunit: ["phpunit"],
  ruby: ["ruby-full"], gem: ["ruby-full"], bundle: ["ruby-bundler"], bundler: ["ruby-bundler"],
  rspec: ["ruby-rspec"], rake: ["rake"],
  mix: ["elixir"], elixir: ["elixir"], erl: ["erlang"], rebar3: ["rebar3"],
  ghc: ["ghc"], cabal: ["cabal-install"], stack: ["haskell-stack"],
  clojure: ["clojure"], lein: ["leiningen"], ocaml: ["ocaml"], dune: ["ocaml-dune"],
  nim: ["nim"], nimble: ["nim"], dub: ["dub"], prove: ["perl"], cpanm: ["cpanminus"],
  Rscript: ["r-base"], R: ["r-base"], git: ["git"], curl: ["curl"], unzip: ["unzip"],
};

// Installed through npm once npm itself exists.
const NPM_GLOBALS = { pnpm: "pnpm", yarn: "yarn" };

/**
 * Official installers for tools Debian does not ship.
 * Each value is one shell command. Binaries are linked into /usr/local/bin,
 * which is already on the friend PC's PATH. Privileged steps use `sudo -n`.
 */
const DIRECT_INSTALL = {
  dotnet: 'curl -fsSL https://dot.net/v1/dotnet-install.sh -o /tmp/rt-dotnet-install.sh && bash /tmp/rt-dotnet-install.sh --install-dir "$HOME/.dotnet" && printf \'%s\\n\' \'#!/bin/sh\' \'export DOTNET_ROOT="$HOME/.dotnet"\' \'export PATH="$DOTNET_ROOT:$PATH"\' \'exec "$DOTNET_ROOT/dotnet" "$@"\' | sudo -n tee /usr/local/bin/dotnet >/dev/null && sudo -n chmod 755 /usr/local/bin/dotnet',
  deno: 'curl -fsSL https://deno.land/install.sh | DENO_INSTALL="$HOME/.deno" sh && sudo -n ln -sfn "$HOME/.deno/bin/deno" /usr/local/bin/deno',
  bun: 'curl -fsSL https://bun.sh/install | bash && sudo -n ln -sfn "$HOME/.bun/bin/bun" /usr/local/bin/bun',
  uv: 'curl -LsSf https://astral.sh/uv/install.sh | sh && sudo -n ln -sfn "$HOME/.local/bin/uv" /usr/local/bin/uv && sudo -n ln -sfn "$HOME/.local/bin/uvx" /usr/local/bin/uvx',
  zig: 'python3 -c \'import json,urllib.request,platform,pathlib; d=json.load(urllib.request.urlopen("https://ziglang.org/download/index.json")); ver=next(k for k in d if k!="master"); arch="aarch64" if platform.machine() in ("aarch64","arm64") else "x86_64"; pathlib.Path("/tmp/rt-zig.url").write_text(d[ver][arch+"-linux"]["tarball"])\' && curl -fL "$(cat /tmp/rt-zig.url)" -o /tmp/rt-zig.tar.xz && rm -rf /tmp/rt-zig && mkdir /tmp/rt-zig && tar -xJf /tmp/rt-zig.tar.xz -C /tmp/rt-zig --strip-components=1 && sudo -n rm -rf /usr/local/share/zig && sudo -n mv /tmp/rt-zig /usr/local/share/zig && sudo -n ln -sfn /usr/local/share/zig/zig /usr/local/bin/zig',
  swift: 'curl -fsSL https://swiftlang.github.io/swiftly/swiftly-install.sh | bash -s -- --disable-confirmation && "$HOME/.local/share/swiftly/bin/swiftly" install latest --assume-yes --post-install-file=/dev/null && sudo -n ln -sfn "$HOME/.local/share/swiftly/bin/swift" /usr/local/bin/swift && sudo -n ln -sfn "$HOME/.local/share/swiftly/bin/swiftc" /usr/local/bin/swiftc',
  dart: 'sudo -n rm -f /usr/share/keyrings/dart.gpg && curl -fsSL https://dl-ssl.google.com/linux/linux_signing_key.pub | sudo -n gpg --dearmor -o /usr/share/keyrings/dart.gpg && echo \'deb [signed-by=/usr/share/keyrings/dart.gpg] https://storage.googleapis.com/download.dartlang.org/linux/debian stable main\' | sudo -n tee /etc/apt/sources.list.d/dart_stable.list >/dev/null && sudo -n apt-get update -qq && sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y dart && sudo -n ln -sfn /usr/lib/dart/bin/dart /usr/local/bin/dart',
  flutter: 'rm -rf /tmp/rt-flutter && git clone --depth 1 -b stable https://github.com/flutter/flutter.git /tmp/rt-flutter && sudo -n rm -rf /usr/local/share/flutter && sudo -n mv /tmp/rt-flutter /usr/local/share/flutter && sudo -n ln -sfn /usr/local/share/flutter/bin/flutter /usr/local/bin/flutter && sudo -n ln -sfn /usr/local/share/flutter/bin/dart /usr/local/bin/dart && flutter config --no-analytics && flutter precache --linux',
  julia: 'curl -fsSL https://install.julialang.org | sh -s -- -y && sudo -n ln -sfn "$HOME/.juliaup/bin/julia" /usr/local/bin/julia',
  crystal: "curl -fsSL https://crystal-lang.org/install.sh | sudo -n bash",
  sbt: 'sudo -n rm -f /usr/share/keyrings/sbt-archive-keyring.gpg && curl -fsSL "https://keyserver.ubuntu.com/pks/lookup?op=get&search=0x2EE0EA64E40A89B84B2DF73499E82A75642AC823" | sudo -n gpg --dearmor -o /usr/share/keyrings/sbt-archive-keyring.gpg && echo \'deb [signed-by=/usr/share/keyrings/sbt-archive-keyring.gpg] https://repo.scala-sbt.org/scalasbt/debian all main\' | sudo -n tee /etc/apt/sources.list.d/sbt.list >/dev/null && sudo -n apt-get update -qq && sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y sbt',
};

// Shown only where the direct installer cannot run (Windows) or the tool is unknown.
const MANUAL_HINTS = {
  dotnet: "Install the .NET SDK from Microsoft's Debian package feed (packages.microsoft.com), e.g. the dotnet-sdk-8.0 package.",
  swift: "Install Swift from swift.org (not packaged by Debian).",
  dart: "Install the Dart SDK from dart.dev.",
  flutter: "Install Flutter from flutter.dev.",
  zig: "Install Zig from ziglang.org.",
  crystal: "Install Crystal from crystal-lang.org.",
  julia: "Install Julia from julialang.org.",
  deno: "Install Deno from deno.com.",
  bun: "Install Bun from bun.sh.",
  sbt: "Install sbt from scala-sbt.org.",
  uv: "Install uv from docs.astral.sh/uv.",
};

const DIRECT_PREREQS = ["curl", "ca-certificates", "unzip", "xz-utils", "git", "python3", "gnupg"];

/**
 * Turn a list of missing tools into install commands.
 * Returns { commands, packages, manual: [{ tool, hint }] }.
 *
 * System packages use `sudo -n` (never prompts): if sudo needs a password the
 * command fails cleanly and the caller reports it instead of hanging.
 */
function planToolInstall(tools, options = {}) {
  const platform = options.platform || process.platform;
  const hasApt = options.hasApt !== false && platform === "linux";
  const root = options.root || "";
  const venvPython = root && fs.existsSync(path.join(root, ".venv", "bin", "python")) ? ".venv/bin/python" : "";

  const packages = [];
  const npmGlobals = [];
  const tail = []; // commands that need no root and run after the system packages
  const direct = [];
  const manual = [];
  let makeVenv = false;

  for (const tool of tools || []) {
    if (tool === "python-venv") {
      makeVenv = true;
      continue;
    }
    if (tool === "python3-venv") makeVenv = true; // create the venv once the package is there
    if ((tool === "pytest" || tool === "pip") && venvPython) {
      // Inside a project venv, Python packages are installed with its own pip.
      if (tool === "pytest") tail.push(`${venvPython} -m pip install pytest`);
      continue;
    }
    if (NPM_GLOBALS[tool]) {
      npmGlobals.push(NPM_GLOBALS[tool]);
      continue;
    }
    if (platform === "linux" && DIRECT_INSTALL[tool]) {
      direct.push(DIRECT_INSTALL[tool]);
      continue;
    }
    if (MANUAL_HINTS[tool]) {
      manual.push({ tool, hint: MANUAL_HINTS[tool] });
      continue;
    }
    const wanted = DEBIAN_PACKAGES[tool];
    if (wanted && hasApt) {
      for (const name of wanted) if (!packages.includes(name)) packages.push(name);
    } else if (wanted) {
      manual.push({ tool, hint: `Install ${tool} with this system's package manager (Debian package: ${wanted.join(", ")}).` });
    } else {
      manual.push({ tool, hint: `No known package for "${tool}"; install it by hand or put an explicit setup command in the job.` });
    }
  }

  const commands = [];
  if (direct.length && hasApt) {
    for (const name of DIRECT_PREREQS) if (!packages.includes(name)) packages.push(name);
  }
  if (packages.length) {
    commands.push("sudo -n apt-get update -qq");
    commands.push(`sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y ${packages.join(" ")}`);
  }
  if (npmGlobals.length) {
    if (hasApt) commands.push(`sudo -n npm install -g ${npmGlobals.join(" ")}`);
    else for (const name of npmGlobals) manual.push({ tool: name, hint: `Run: npm install -g ${name}` });
  }
  if (makeVenv && platform !== "win32" && !venvPython) commands.push("python3 -m venv .venv");
  commands.push(...tail);
  commands.push(...direct);
  return { commands, packages, manual };
}

module.exports = {
  IGNORE_DIRS,
  isSourceFile,
  findFiles,
  detectToolchains,
  detectSetupCommands,
  detectVerifyCommands,
  detectVerifyPlans,
  detectServePlans,
  commandExits,
  diagnoseMissingTools,
  planToolInstall,
};
