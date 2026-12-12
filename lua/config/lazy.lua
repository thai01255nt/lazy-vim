local lazypath = vim.fn.stdpath("data") .. "/lazy/lazy.nvim"
if not (vim.uv or vim.loop).fs_stat(lazypath) then
  local lazyrepo = "https://github.com/folke/lazy.nvim.git"
  local out = vim.fn.system({ "git", "clone", "--filter=blob:none", "--branch=stable", lazyrepo, lazypath })
  -- Supply-chain guard: check out the lazy.nvim commit pinned in lazy-lock.json
  -- instead of the latest stable tag.
  if vim.v.shell_error == 0 then
    local ok, lock = pcall(function()
      return vim.json.decode(table.concat(vim.fn.readfile(vim.fn.stdpath("config") .. "/lazy-lock.json"), "\n"))
    end)
    local commit = ok and type(lock) == "table" and lock["lazy.nvim"] and lock["lazy.nvim"].commit
    if commit then
      out = vim.fn.system({ "git", "-C", lazypath, "checkout", "--quiet", commit })
    end
  end
  if vim.v.shell_error ~= 0 then
    vim.fn.delete(lazypath, "rf")
    vim.api.nvim_echo({
      { "Failed to clone lazy.nvim:\n", "ErrorMsg" },
      { out, "WarningMsg" },
      { "\nPress any key to exit..." },
    }, true, {})
    vim.fn.getchar()
    os.exit(1)
  end
end
vim.opt.rtp:prepend(lazypath)

require("lazy").setup({
  spec = {
    {
      "LazyVim/LazyVim",
      import = "lazyvim.plugins",
      opts = {
        colorscheme = "gruvbox-material",
        -- colorscheme = "everforest",
        -- colorscheme = "forestbones",
        -- colorscheme = "rose-pine-dawn",
        -- colorscheme = "nord",
        -- colorscheme = "solarized-osaka",
        -- colorscheme = "tokyonight",
        -- sv,
      },
    },
    { import = "lazyvim.plugins.extras.lang.json" },
    { import = "lazyvim.plugins.extras.lang.typescript" },
    { import = "lazyvim.plugins.extras.lang.tailwind" },
    { import = "lazyvim.plugins.extras.lang.rust" },
    { import = "lazyvim.plugins.extras.linting.eslint" },
    { import = "lazyvim.plugins.extras.lang.java" },
    { import = "lazyvim.plugins.extras.formatting.prettier" },
    { import = "lazyvim.plugins.extras.ai.copilot" },
    { import = "plugins" },
  },
  defaults = {
    lazy = false,
    version = false,
  },
  install = { colorscheme = { "gruvbox-material", "everforest", "habamax" } },
  checker = { enabled = true },
  performance = {
    rtp = {
      disabled_plugins = {
        "gzip",
        "tarPlugin",
        "tohtml",
        "tutor",
        "zipPlugin",
      },
    },
  },
})
