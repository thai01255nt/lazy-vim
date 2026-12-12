-- Supply-chain guard: pin every plugin listed in lazy-lock.json, so that
-- `:Lazy update` / `:Lazy sync` / the update checker never move a plugin to new
-- upstream code. lazy.nvim has no global pin option, so this returns one
-- name-only fragment (`{ "<name>" }`, no slash: no url) per lockfile entry; it merges into the plugin's real spec
-- by name, and `optional = true` drops it when nothing else defines the plugin.
--
-- Deliberate update: start Neovim with NVIM_UNPIN=1, run `:Lazy update`,
-- review the lazy-lock.json diff (git diff), then commit it.
if vim.env.NVIM_UNPIN == "1" then
  return {}
end

local lockfile = vim.fn.stdpath("config") .. "/lazy-lock.json"
local fd = io.open(lockfile, "r")
if not fd then
  return {}
end
local ok, lock = pcall(vim.json.decode, fd:read("*a"))
fd:close()
if not ok or type(lock) ~= "table" then
  vim.schedule(function()
    vim.notify("pin.lua: cannot parse " .. lockfile .. "; plugins are NOT pinned", vim.log.levels.ERROR)
  end)
  return {}
end

local specs = {}
for name in pairs(lock) do
  specs[#specs + 1] = { name, pin = true, optional = true }
end
return specs
