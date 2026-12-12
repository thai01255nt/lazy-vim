-- Supply-chain guard for Mason packages: version + sha256 pins in mason-lock.json.
-- See lua/config/mason_lock.lua. Hooked in through `opts` so LazyVim's own mason
-- `config` (setup + ensure_installed) still runs, after the hook is in place.
return {
  {
    "mason-org/mason.nvim",
    cmd = { "MasonLockWrite", "MasonLockVerify" },
    opts = function()
      require("config.mason_lock").setup()
    end,
  },
}
