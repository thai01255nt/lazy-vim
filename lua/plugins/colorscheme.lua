return {
  {
    "folke/tokyonight.nvim",
    lazy = true,
    priority = 1000,
    config = function()
      -- vim.api.nvim_set_hl(0, "CursorColumn", { bg = "white" })
      require("tokyonight").setup({
        transparent = vim.g.transparent_background == true,
        styles = {
          slidebars = "transparent",
          floast = "transparent",
        },
        on_colors = function(_, _)
          vim.api.nvim_set_hl(0, "CursorLine", { underline = true })
          vim.api.nvim_set_hl(0, "ColorColumn", { bg = "#414868" })
        end,
      })
    end,
  },
  {
    "craftzdog/solarized-osaka.nvim",
    pin = true,
    lazy = false,
    priority = 1000,
    config = function()
      -- vim.api.nvim_set_hl(0, "CursorColumn", { bg = "white" })
      require("tokyonight").setup({
        transparent = vim.g.transparent_background == true,
        styles = {
          slidebars = "transparent",
          floast = "transparent",
        },
        on_colors = function(_, _)
          vim.api.nvim_set_hl(0, "CursorLine", { underline = true })
          vim.api.nvim_set_hl(0, "ColorColumn", { bg = "#414868" })
        end,
      })
    end,
  },
  {
    "nordtheme/vim",
    pin = true,
    lazy = true,
  },
  {
    "rose-pine/neovim",
    name = "rose-pine",
    lazy = false,
    priority = 1000,
    opts = {
      variant = "dawn",
      dark_variant = "main",
      styles = { transparency = vim.g.transparent_background == true },
      -- rose-pine italicises every variable and attribute, which in Python is most
      -- of the file. Keep italics for comments, parameters and self/cls only.
      highlight_groups = {
        ["@variable"] = { italic = false },
        ["@property"] = { italic = false },
      },
    },
  },
  -- Fewer colours than rose-pine: contrast and bold/italic instead of hues.
  -- Light variants: zenbones, forestbones, seoulbones, rosebones, tokyobones, neobones.
  {
    "zenbones-theme/zenbones.nvim",
    dependencies = { "rktjmp/lush.nvim" },
    lazy = true,
  },
  -- Everforest light (background from options.lua); contrast: soft, medium, hard.
  {
    "sainnhe/everforest",
    lazy = false,
    priority = 1000,
    init = function()
      vim.g.everforest_background = "medium"
      vim.g.everforest_better_performance = 1
    end,
  },
  -- Gruvbox Material light (:colorscheme gruvbox-material); contrast: soft, medium, hard.
  {
    "sainnhe/gruvbox-material",
    lazy = false,
    priority = 1000,
    init = function()
      vim.g.gruvbox_material_background = "medium"
      vim.g.gruvbox_material_better_performance = 1
    end,
  },
}
