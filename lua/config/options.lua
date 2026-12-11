-- Options are automatically loaded before lazy.nvim startup
-- Default options that are always set: https://github.com/LazyVim/LazyVim/blob/main/lua/lazyvim/config/options.lua
-- Add any additional options here

-- WSL: $XDG_RUNTIME_DIR may not exist, so nvim starts without a server and $NVIM is empty
-- in :terminal (lazygit `e` then spawns a nested nvim). Start one in /tmp instead.
if vim.v.servername == "" then
  local dir = ("/tmp/nvim.%s"):format(vim.env.USER or "user")
  vim.fn.mkdir(dir, "p", "0o700")
  pcall(vim.fn.serverstart, ("%s/%d.sock"):format(dir, vim.fn.getpid()))
end

vim.opt.background = "light"
-- false: the colorscheme's own background; true: the terminal's (lua/config/autocmds.lua)
vim.g.transparent_background = false
vim.opt.mouse = "a"
vim.opt.guicursor =
  "n-v-c:block,i-ci-ve:ver25,r-cr:hor20,o:hor50,a:blinkwait700-blinkoff400-blinkon250-Cursor/lCursor,sm:block-blinkwait175-blinkoff150-blinkon175"
vim.opt.encoding = "utf-8"
vim.opt.fileencoding = "utf-8"

vim.opt.number = true

vim.opt.title = true
vim.opt.autoindent = true
vim.opt.smartindent = true
vim.opt.hlsearch = true
vim.opt.backup = false
vim.opt.showcmd = true
vim.opt.cmdheight = 1
vim.opt.laststatus = 3
vim.opt.expandtab = true
vim.opt.scrolloff = 10
-- vim.opt.shell = "fish"

vim.opt.ignorecase = true -- Case insensitive searching UNLESS /C or capital in search
vim.opt.smartcase = true
vim.opt.smarttab = true
vim.opt.breakindent = true
vim.opt.shiftwidth = 2
-- vim.opt.tabstop = 2
vim.opt.wrap = false -- No Wrap lines
vim.opt.backspace = { "start", "eol", "indent" }
vim.opt.cursorline = true
vim.opt.wildignore:append({ "*/node_modules/*", "venv/*", "*__pycache__*" })
vim.opt.splitbelow = true -- Put new windows below current
vim.opt.splitright = true -- Put new windows right of current
vim.opt.splitkeep = "cursor"
vim.opt.colorcolumn = "120"
-- Undercurl
vim.cmd([[let &t_Cs = "\e[4:3m"]])
vim.cmd([[let &t_Ce = "\e[4:0m"]])
-- Add asterisks in block comments
vim.opt.formatoptions:append({ "r" })

-- folding
vim.opt.foldexpr = "nvim_treesitter#foldexpr()"
vim.opt.foldmethod = "expr"

vim.g.lazyvim_picker = "telescope"
vim.g.snacks_animate = false
vim.g.lazyvim_cmp = "nvim-cmp"

-- WSL: the auto-detected provider is xsel over WSLg, and `xsel -o -b` can hang forever, which freezes nvim on any
-- read of the + register. Copy with OSC 52 (the terminal), paste from the Windows clipboard via powershell (UTF-8).
-- Over SSH (e.g. Termux, then tmux attach) OSC 52 puts a yank on the remote device's clipboard, not on Windows', so
-- reading the Windows clipboard would paste stale text: there, paste returns the last text this nvim copied.
if vim.fn.has("wsl") == 1 then
  local osc52 = require("vim.ui.clipboard.osc52")
  local powershell = {
    "powershell.exe",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Console]::Out.Write($(Get-Clipboard -Raw).tostring().replace("`r", ""))',
  }
  local last = { ["+"] = { "" }, ["*"] = { "" } }

  -- True when the terminal in use came in over SSH: inside tmux, the client that last used this session (one tmux
  -- server can have a local and an SSH client attached at once); outside tmux, nvim's own environment.
  local function over_ssh()
    if not vim.env.TMUX then
      return vim.env.SSH_CONNECTION ~= nil
    end
    local pid = vim.trim(vim.fn.system({ "tmux", "display-message", "-p", "#{client_pid}" }))
    local f = pid:match("^%d+$") and io.open("/proc/" .. pid .. "/environ", "rb")
    if not f then
      return false
    end
    local env = "\0" .. f:read("*a")
    f:close()
    return env:find("\0SSH_CONNECTION=", 1, true) ~= nil
  end

  -- Over SSH, also write the Windows clipboard (as tmux's copy-command does), since apps on this machine read it: fish's
  -- Ctrl-V runs `powershell.exe Get-Clipboard`. UTF-16LE keeps Vietnamese text intact through clip.exe.
  local function copy(reg)
    local send = osc52.copy(reg)
    return function(lines, regtype)
      last[reg] = lines
      send(lines, regtype)
      if reg == "+" and over_ssh() then
        vim.system(
          { "sh", "-c", "iconv -f utf-8 -t utf-16le | /mnt/c/Windows/System32/clip.exe" },
          { stdin = table.concat(lines, "\n") }
        )
      end
    end
  end

  -- Returns lines only; the provider restores the register type when they match its own copy cache.
  local function paste(reg)
    return function()
      if over_ssh() then
        return last[reg]
      end
      return vim.fn.systemlist(powershell, { "" }, 1)
    end
  end

  vim.g.clipboard = {
    name = "wsl-osc52-powershell",
    copy = { ["+"] = copy("+"), ["*"] = copy("*") },
    paste = { ["+"] = paste("+"), ["*"] = paste("*") },
    cache_enabled = 0,
  }
end
vim.o.clipboard = "unnamedplus"
vim.api.nvim_create_autocmd("TextYankPost", {
  callback = function()
    -- vim.highlight.on_yank()
    local copy_to_unnamedplus = require("vim.ui.clipboard.osc52").copy("+")
    copy_to_unnamedplus(vim.v.event.regcontents)
    local copy_to_unnamed = require("vim.ui.clipboard.osc52").copy("*")
    copy_to_unnamed(vim.v.event.regcontents)
  end,
})
