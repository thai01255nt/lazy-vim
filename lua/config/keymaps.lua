-- Keymaps are automatically loaded on the VeryLazy event
-- Default keymaps that are always set: https://github.com/LazyVim/LazyVim/blob/main/lua/lazyvim/config/keymaps.lua
-- Add any additional keymaps here
local keymap = vim.keymap
local opts = { noremap = true, silent = true }

-- Increment/decrement number
keymap.set("n", "+", "<C-a>")
keymap.set("n", "-", "<C-x>")

-- Delete a word backward
--keymap.set("n", "dw", "vb_d")

-- Select all
keymap.set("n", "<C-a>", "gg<S-v>G")

-- Jumplist
--keymap.set("n", "<C-m>", "<C-i>", opts)
-- New edit in current folder
keymap.set("n", "<leader>bn", ":edit %:h/", { desc = "[b]uffer [n]ew in current folder" })
-- New tab
keymap.set("n", "<leader>te", ":tabedit %:h/", { desc = "new [t]ab [e]dit in current folder" })
keymap.set("n", "<tab>", ":tabnext<Return>", opts)
keymap.set("n", "<s-tab>", ":tabprev<Return>", opts)
-- Move current window to tab N (count), e.g. 2<leader>tm; no count = next tab.
-- Keeps cursor and scroll; moving the last window of a tab closes that tab.
keymap.set("n", "<leader>tm", function()
  local ntabs = vim.fn.tabpagenr("$")
  local target = vim.v.count > 0 and vim.v.count or (vim.fn.tabpagenr() % ntabs) + 1
  if ntabs < 2 or target > ntabs or target == vim.fn.tabpagenr() then
    vim.notify("No other tab " .. target, vim.log.levels.WARN)
    return
  end
  local dest = vim.api.nvim_list_tabpages()[target] -- a handle, still valid after this tab closes
  local buf = vim.api.nvim_get_current_buf()
  local view = vim.fn.winsaveview()
  vim.cmd("close")
  vim.api.nvim_set_current_tabpage(dest)
  vim.cmd("vert sbuffer " .. buf)
  vim.fn.winrestview(view)
end, { desc = "[t]ab [m]ove window to tab N" })
-- split window
keymap.set("n", "ss", ":split<Return>", opts)
keymap.set("n", "sv", ":vsplit<Return>", opts)
-- Move Window
keymap.set("n", "sh", "<C-w>h")
keymap.set("n", "sk", "<C-w>k")
keymap.set("n", "sj", "<C-w>j")
keymap.set("n", "sl", "<C-w>l")
-- <C-h/j/k/l> wrap around at the edge (terminal mode: lua/plugins/editor.lua)
for _, dir in ipairs({ "h", "j", "k", "l" }) do
  keymap.set("n", "<C-" .. dir .. ">", function()
    require("win_nav").go(dir)
  end, { desc = "Go to window " .. dir .. " (wrap)" })
end
-- swap window
keymap.set("n", "sw", "<C-w>r")
-- rotate window from horizontal to vertical
keymap.set("n", "srh", "<C-w>H")
-- rotate window from vertical to horizontal
keymap.set("n", "srj", "<C-w>J")

-- Resize window
keymap.set("n", "<C-w><C-left>", "10<C-W><")
keymap.set("n", "<C-w><C-right>", "10<C-W>>")
keymap.set("n", "<C-w><C-up>", "2<C-W>+")
keymap.set("n", "<C-w><C-down>", "2<C-W>-")

-- Delete marks: dm{char} deletes one mark, dM deletes all lowercase marks of the buffer
keymap.set("n", "dm", function()
  local ok, char = pcall(vim.fn.getcharstr)
  if ok and char:match("^[%a%d]$") then
    vim.cmd("delmarks " .. char)
    vim.notify("Deleted mark " .. char)
  end
end, { desc = "Delete mark" })
keymap.set("n", "dM", "<cmd>delmarks!<cr>", { desc = "Delete all buffer marks" })

-- Formatting on save (yaml, json, ts, js via prettier; sql via sql-formatter) runs in conform.nvim before the write:
-- lua/plugins/formatting.lua
-- Diagnostics
-- keymap.set("n", "<C-j>", function()
--   vim.diagnostics.goto_next()
-- end, opts)
local esc = vim.api.nvim_replace_termcodes("<Esc>", true, true, true)
vim.api.nvim_create_autocmd("FileType", {
  pattern = { "javascript", "typescript" },
  callback = function()
    vim.fn.setreg("l", "yoconsole.log('[LOG_DEV] " .. esc .. "pa:', " .. esc .. "pl")
  end,
})
vim.api.nvim_create_autocmd("FileType", {
  pattern = { "python" },
  callback = function()
    vim.fn.setreg("l", "yoLOGGER.info(f'[LOG_DEV] " .. esc .. "pa: {str(" .. esc .. "pa)}'" .. esc .. "l")
    vim.fn.setreg("p", "yoprint(f'[LOG_DEV] " .. esc .. "pa: {str(" .. esc .. "pa)}'" .. esc .. "l")
  end,
})

-- Line history: one entry per commit that touched the cursor line; the preview shows
-- only that commit's hunk for this line, rendered by diff_preview (no +/- markers).
keymap.set("n", "<leader>gb", function()
  local diff_preview = require("diff_preview")
  local file = vim.api.nvim_buf_get_name(0)
  local ft = vim.bo.filetype
  local line = vim.fn.line(".")
  local out = vim.fn.systemlist({
    "git", "-C", vim.fn.fnamemodify(file, ":h"), "log", "--no-color", "--date=short",
    "--format=@@@C@@@%h%x09%an%x09%ad%x09%s", "-L", line .. ",+1:" .. file,
  })
  if vim.v.shell_error ~= 0 then
    vim.notify(table.concat(out, "\n"), vim.log.levels.WARN, { title = "Git Line History" })
    return
  end
  local items, item = {}, nil
  for _, l in ipairs(out) do
    local commit, author, date, msg = l:match("^@@@C@@@(%S+)\t(.-)\t(.-)\t(.*)$")
    if commit then
      item = { commit = commit, author = author, date = date, msg = msg, text = commit .. " " .. author .. " " .. msg, diff = {} }
      items[#items + 1] = item
    elseif item then
      item.diff[#item.diff + 1] = l
    end
  end
  Snacks.picker({
    title = "Line History",
    items = items,
    format = "git_log",
    confirm = "git_checkout",
    preview = function(ctx)
      local it = ctx.item
      local c, a = #it.commit, #it.author
      local first = it.commit .. "  " .. it.author .. "  " .. it.date
      ctx.preview:reset()
      ctx.preview:set_title(it.commit)
      diff_preview.render(ctx.buf, diff_preview.parse(it.diff), ft, {
        { text = first, spans = { { 0, c, "Constant" }, { c + 2, c + 2 + a, "Identifier" }, { c + a + 4, #first, "Comment" } } },
        { text = it.msg, hl = "Title" },
        { text = "" },
      })
    end,
  })
end, { desc = "Git Line History" })

-- Hunks of the current file, staged and unstaged, on the left (under Neo-tree when it is open)
keymap.set("n", "<leader>ghl", function()
  require("hunks").toggle()
end, { desc = "List Hunks" })

-- Translate selection or pasted text (translate-shell)
require("config.translate")
