-- Translate text with translate-shell (`trans`, Google Translate backend).
-- Vietnamese text goes to English; any other text goes to Vietnamese.
--   <leader>tv (visual)  translate the selection
--   <leader>tt (normal)  open a box, paste text, <CR> in normal mode translates it
-- Result window: q/<Esc> close, y copies the whole translation.
local M = {}

local VI_CHARS = vim.regex(
  [=[\c[ăâđêôơưàáạảãầấậẩẫằắặẳẵèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]]=]
)

local function float(lines, title)
  local buf = vim.api.nvim_create_buf(false, true)
  vim.api.nvim_buf_set_lines(buf, 0, -1, false, lines)
  vim.bo[buf].bufhidden = "wipe"
  local width = math.min(80, vim.o.columns - 4)
  local height = 0
  for _, line in ipairs(lines) do
    height = height + math.max(1, math.ceil(vim.fn.strdisplaywidth(line) / width))
  end
  height = math.max(3, math.min(height, vim.o.lines - 6))
  local win = vim.api.nvim_open_win(buf, true, {
    relative = "editor",
    row = math.floor((vim.o.lines - height) / 2) - 1,
    col = math.floor((vim.o.columns - width) / 2),
    width = width,
    height = height,
    style = "minimal",
    border = "rounded",
    title = title,
    title_pos = "center",
  })
  vim.wo[win].wrap = true
  vim.wo[win].linebreak = true
  local function close()
    if vim.api.nvim_win_is_valid(win) then
      vim.api.nvim_win_close(win, true)
    end
  end
  vim.keymap.set("n", "q", close, { buffer = buf, nowait = true })
  vim.keymap.set("n", "<Esc>", close, { buffer = buf, nowait = true })
  return buf, close
end

local function show(lines, title)
  local buf, close = float(lines, title)
  vim.bo[buf].modifiable = false
  vim.keymap.set("n", "y", function()
    vim.fn.setreg("+", table.concat(lines, "\n"))
    close()
    vim.notify("Translation copied")
  end, { buffer = buf, nowait = true })
end

function M.translate(text)
  text = vim.trim(text or "")
  if text == "" then
    return
  end
  if vim.fn.executable("trans") == 0 then
    vim.notify("trans not found: sudo apt install translate-shell", vim.log.levels.ERROR)
    return
  end
  local target = VI_CHARS:match_str(text) and "en" or "vi"
  vim.system({ "trans", "-b", "-no-ansi", ":" .. target, text }, { text = true }, function(res)
    vim.schedule(function()
      local out = vim.trim(res.stdout or "")
      if res.code ~= 0 or out == "" then
        vim.notify("trans failed: " .. vim.trim(res.stderr or ""), vim.log.levels.ERROR)
        return
      end
      show(vim.split(out, "\n"), " → " .. target .. " ")
    end)
  end)
end

function M.selection()
  local lines = vim.fn.getregion(vim.fn.getpos("v"), vim.fn.getpos("."), { type = vim.fn.mode() })
  vim.api.nvim_feedkeys(vim.keycode("<Esc>"), "nx", false)
  M.translate(table.concat(lines, "\n"))
end

function M.input()
  local buf, close = float({ "" }, " paste text, <CR> in normal mode to translate ")
  vim.keymap.set("n", "<CR>", function()
    local text = table.concat(vim.api.nvim_buf_get_lines(buf, 0, -1, false), "\n")
    close()
    M.translate(text)
  end, { buffer = buf, nowait = true })
  vim.cmd.startinsert()
end

vim.keymap.set("x", "<leader>tv", M.selection, { desc = "[t]ranslate selection (vi <-> en)" })
vim.keymap.set("n", "<leader>tt", M.input, { desc = "[t]ranslate pasted [t]ext (vi <-> en)" })

return M
