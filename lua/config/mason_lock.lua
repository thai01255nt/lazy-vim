-- Supply-chain guard for Mason packages: mason-lock.json (config root) pins each
-- package to a version AND a sha256 of its installed directory.
--
-- * Version pin: Package:install() without an explicit version installs the
--   locked version (ensure_installed, :MasonInstall pkg, the :Mason UI update).
--   An explicit version (`:MasonInstall pkg@x`) passes through: deliberate update.
-- * Checksum: after every successful install the package directory is hashed and
--   compared with the lock; on a mismatch the package is uninstalled (ERROR).
--   Not checked at startup (cost); run :MasonLockVerify for a full check.
-- * Packages whose same-version reinstall is not byte-identical carry
--   `"sha256": null, "unstable": "<reason>"` and are checked by version only.
--   To checksum one anyway: delete its "unstable" field, then :MasonLockWrite <pkg>.
--
-- Deliberate update: `:MasonInstall <pkg>@<version>` (or start Neovim with
-- NVIM_UNPIN=1 to install latest), check it, `:MasonLockWrite <pkg>`, review the
-- mason-lock.json diff and commit it.
local M = {}

M.path = vim.fn.stdpath("config") .. "/mason-lock.json"

-- Files written at runtime (logs, caches, bytecode), excluded from the hash.
-- Paths are relative to the package directory.
M.exclude = {
  ["*"] = {
    "mason-receipt.json", -- install timestamps; the version is checked separately
    "mason-schemas", -- LSP-settings JSON schema (data, not code), fetched from an unversioned URL (e.g. a master branch)
  },
  ["lua-language-server"] = { "libexec/log", "libexec/meta" }, -- luals logs and generated meta files
  jdtls = { "configuration" }, -- Eclipse/OSGi runtime configuration area
}

local function unpinned()
  return vim.env.NVIM_UNPIN == "1"
end

local function notify(msg, level)
  vim.schedule(function()
    vim.notify(msg, level or vim.log.levels.INFO, { title = "mason-lock" })
  end)
end

-- Byte-wise string order (independent of locale).
local function byte_lt(a, b)
  local n = math.min(#a, #b)
  for i = 1, n do
    local x, y = a:byte(i), b:byte(i)
    if x ~= y then
      return x < y
    end
  end
  return #a < #b
end

---@return table<string, {version:string, source?:string, sha256?:string|vim.NIL, unstable?:string}>
function M.read()
  local fd = io.open(M.path, "r")
  if not fd then
    return {}
  end
  local ok, lock = pcall(vim.json.decode, fd:read("*a"), { luanil = { object = true } })
  fd:close()
  if not ok or type(lock) ~= "table" then
    notify("cannot parse " .. M.path, vim.log.levels.ERROR)
    return {}
  end
  return lock
end

-- One package per line, sorted, like lazy-lock.json (readable git diffs).
function M.write(lock)
  local names = vim.tbl_keys(lock)
  table.sort(names, byte_lt)
  local lines = { "{" }
  for i, name in ipairs(names) do
    local e = lock[name]
    local fields = {}
    for _, k in ipairs({ "version", "source", "sha256", "unstable" }) do
      local v = e[k]
      if k == "sha256" and v == nil then
        v = vim.NIL
      end
      if v ~= nil then
        fields[#fields + 1] = ("%s: %s"):format(vim.json.encode(k), vim.json.encode(v))
      end
    end
    lines[#lines + 1] = ("  %s: { %s }%s"):format(
      vim.json.encode(name),
      table.concat(fields, ", "),
      i < #names and "," or ""
    )
  end
  lines[#lines + 1] = "}"
  vim.fn.writefile(lines, M.path)
end

local function is_excluded(name, rel)
  local base = vim.fs.basename(rel)
  if base == "__pycache__" or base:match("%.pyc$") then
    return true
  end
  for _, list in ipairs({ M.exclude["*"], M.exclude[name] or {} }) do
    for _, ex in ipairs(list) do
      if rel == ex then
        return true
      end
    end
  end
  return false
end

local function hasher()
  if vim.fn.executable("sha256sum") == 1 then
    return { "sha256sum", "--" }
  end
  return { "shasum", "-a", "256", "--" }
end

--- sha256 of a package directory: sorted relative paths + file contents
--- (+ symlink targets), runtime files excluded.
---@param name string package name (selects the exclude list)
---@param dir string package install dir
---@param cb? fun(hash: string?, err: string?, manifest: string?) async when given; else sync
function M.hash_dir(name, dir, cb)
  local files, links = {}, {}
  for rel, type in
    vim.fs.dir(dir, {
      depth = math.huge,
      skip = function(d)
        return not is_excluded(name, d)
      end,
    })
  do
    if not is_excluded(name, rel) then
      if type == "file" then
        files[#files + 1] = rel
      elseif type == "link" then
        links[#links + 1] = rel
      end
    end
  end
  table.sort(files, byte_lt)
  table.sort(links, byte_lt)

  local function finish(res)
    if res.code ~= 0 then
      return nil, ("hashing %s failed: %s"):format(dir, res.stderr or "")
    end
    local sums = {}
    for line in res.stdout:gmatch("[^\n]+") do
      sums[#sums + 1] = line:match("^\\?(%x+)")
    end
    if #sums ~= #files then
      return nil, ("hashing %s: %d sums for %d files"):format(dir, #sums, #files)
    end
    local out = { "mason-lock-v1" }
    for i, rel in ipairs(files) do
      out[#out + 1] = ("F %s %s"):format(sums[i], rel)
    end
    for _, rel in ipairs(links) do
      out[#out + 1] = ("L %s -> %s"):format(rel, vim.uv.fs_readlink(dir .. "/" .. rel) or "?")
    end
    local manifest = table.concat(out, "\n") .. "\n"
    return vim.fn.sha256(manifest), nil, manifest -- manifest is text: no NUL bytes
  end

  local cmd = vim.list_extend({ "xargs", "-0" }, hasher())
  local sopts = { cwd = dir, stdin = table.concat(files, "\0"), text = true }
  if #files == 0 then
    sopts.stdin, cmd = nil, { "true" }
  end
  if cb then
    vim.system(cmd, sopts, function(res)
      vim.schedule(function() -- vim.fn.sha256 is not allowed in a fast event
        cb(finish(res))
      end)
    end)
  else
    return finish(vim.system(cmd, sopts):wait())
  end
end

local function source_of(pkg)
  local ok, receipt = pcall(function()
    return pkg:get_receipt():or_else(nil)
  end)
  return ok and receipt and receipt:get_installed_purl() or nil
end

--- Check one installed package against the lock.
---@param cb fun(status: "ok"|"ok-version-only"|"unlocked"|"version"|"mismatch"|"error", msg: string)
function M.check(pkg, cb)
  local entry = M.read()[pkg.name]
  local version = pkg:get_installed_version()
  if not entry then
    return cb(
      "unlocked",
      ("%s %s is not in mason-lock.json (review it, then :MasonLockWrite %s)"):format(pkg.name, version, pkg.name)
    )
  end
  if entry.version ~= version then
    return cb(
      "version",
      ("%s: installed %s, locked %s (deliberate update? review it, then :MasonLockWrite %s)"):format(
        pkg.name,
        version,
        entry.version,
        pkg.name
      )
    )
  end
  if not entry.sha256 then
    return cb(
      "ok-version-only",
      ("%s %s: version ok, no checksum (%s)"):format(pkg.name, version, entry.unstable or "unstable")
    )
  end
  M.hash_dir(pkg.name, pkg:get_install_path(), function(h, err)
    if not h then
      return cb("error", err)
    end
    if h ~= entry.sha256 then
      return cb(
        "mismatch",
        ("%s %s: CHECKSUM MISMATCH\n  locked %s\n  actual %s"):format(pkg.name, version, entry.sha256, h)
      )
    end
    cb("ok", ("%s %s: checksum ok"):format(pkg.name, version))
  end)
end

--- Verify after a successful install; uninstall on a checksum mismatch.
function M.on_install(pkg)
  M.check(pkg, function(status, msg)
    if status == "mismatch" then
      notify(
        msg .. "\nUninstalling it. If the new content is expected, reinstall and run :MasonLockWrite " .. pkg.name,
        vim.log.levels.ERROR
      )
      pcall(function()
        pkg:uninstall()
      end)
    elseif status == "error" then
      notify(msg, vim.log.levels.ERROR)
    elseif status == "unlocked" or status == "version" then
      notify(msg, vim.log.levels.WARN)
    end
  end)
end

local function installed_packages()
  local registry = require("mason-registry")
  local pkgs = registry.get_installed_packages()
  table.sort(pkgs, function(a, b)
    return a.name < b.name
  end)
  return pkgs
end

--- :MasonLockVerify: check every installed package, report once.
---@param done? fun(results: table<string, {status:string, msg:string}>)
function M.verify_all(done)
  local pkgs = installed_packages()
  local results, pending = {}, #pkgs
  local function report()
    local lines, level = {}, vim.log.levels.INFO
    local counts = {}
    for _, pkg in ipairs(pkgs) do
      local r = results[pkg.name]
      counts[r.status] = (counts[r.status] or 0) + 1
      if r.status == "mismatch" or r.status == "error" then
        level = vim.log.levels.ERROR
      elseif (r.status == "unlocked" or r.status == "version") and level < vim.log.levels.WARN then
        level = vim.log.levels.WARN
      end
      lines[#lines + 1] = ("[%s] %s"):format(r.status, r.msg)
    end
    local lock = M.read()
    for name, e in pairs(lock) do
      if not results[name] then
        lines[#lines + 1] = ("[not-installed] %s %s"):format(name, e.version)
      end
    end
    local summary = {}
    for k, v in pairs(counts) do
      summary[#summary + 1] = k .. "=" .. v
    end
    table.sort(summary)
    notify(("MasonLockVerify: %s\n%s"):format(table.concat(summary, " "), table.concat(lines, "\n")), level)
    if done then
      done(results)
    end
  end
  if pending == 0 then
    return report()
  end
  for _, pkg in ipairs(pkgs) do
    M.check(pkg, function(status, msg)
      results[pkg.name] = { status = status, msg = msg }
      pending = pending - 1
      if pending == 0 then
        report()
      end
    end)
  end
end

--- :MasonLockWrite [pkg...]: record version + sha256 of installed packages.
--- Entries of packages not named (or not installed) are kept; an existing
--- `unstable` reason is kept and its sha256 stays null.
function M.write_installed(names)
  local registry = require("mason-registry")
  local pkgs
  if names and #names > 0 then
    pkgs = {}
    for _, n in ipairs(names) do
      local ok, pkg = pcall(registry.get_package, n)
      if ok and pkg:is_installed() then
        pkgs[#pkgs + 1] = pkg
      else
        notify(n .. " is not installed", vim.log.levels.ERROR)
      end
    end
  else
    pkgs = installed_packages()
  end
  local lock = M.read()
  local written = {}
  for _, pkg in ipairs(pkgs) do
    local old = lock[pkg.name] or {}
    local entry = { version = pkg:get_installed_version(), source = source_of(pkg), unstable = old.unstable }
    local err
    if not entry.unstable then
      entry.sha256, err = M.hash_dir(pkg.name, pkg:get_install_path())
    end
    if err then
      notify(err, vim.log.levels.ERROR)
    else
      lock[pkg.name] = entry
      written[#written + 1] = ("%s %s"):format(pkg.name, entry.version)
    end
  end
  M.write(lock)
  notify(("wrote %d package(s) to %s:\n%s"):format(#written, M.path, table.concat(written, "\n")))
end

function M.setup()
  if M._did_setup then
    return
  end
  M._did_setup = true

  local Package = require("mason-core.package")
  local install = Package.install
  ---@diagnostic disable-next-line: duplicate-set-field
  function Package.install(self, opts, callback)
    opts = opts or {}
    if opts.version == nil and not unpinned() then
      local entry = M.read()[self.name]
      if entry and entry.version then
        opts = vim.tbl_extend("force", {}, opts, { version = entry.version })
        local ok, latest = pcall(self.get_latest_version, self)
        if ok and latest ~= entry.version then
          notify(
            ("%s: installing locked %s (registry latest %s). To update: :MasonInstall %s@%s, then :MasonLockWrite %s"):format(
              self.name,
              entry.version,
              latest,
              self.name,
              latest,
              self.name
            )
          )
        end
      end
    end
    return install(self, opts, callback)
  end

  require("mason-registry"):on("package:install:success", function(pkg)
    vim.schedule(function()
      M.on_install(pkg)
    end)
  end)

  vim.api.nvim_create_user_command("MasonLockWrite", function(a)
    M.write_installed(a.fargs)
  end, {
    nargs = "*",
    desc = "Write version + sha256 of installed Mason packages to mason-lock.json",
    complete = function()
      return vim.tbl_map(function(p)
        return p.name
      end, installed_packages())
    end,
  })
  vim.api.nvim_create_user_command("MasonLockVerify", function()
    M.verify_all()
  end, { desc = "Verify installed Mason packages against mason-lock.json" })
end

return M
