-- Hunks of one file, staged and unstaged, each named after the function, class or global variable it touches.
-- Shown by the Trouble mode `hunks` (lua/trouble/sources/hunks.lua), opened with <leader>ghl.
local M = {}

---@class hunks.Hunk
---@field state "staged"|"unstaged"|"untracked"
---@field lnum integer first line of the hunk in the buffer
---@field end_lnum integer
---@field added integer
---@field removed integer
---@field removed_lines string[]
---@field title string symbol name, else the first changed line
---@field more integer how many other symbols the hunk touches
---@field kind string? LSP symbol kind name, for the icon

-- Tree-sitter node type -> symbol kind. `false`: a wrapper that is no symbol itself. Names come from the field `name`.
local kinds = {
  -- python
  function_definition = "Function",
  class_definition = "Class",
  -- lua, js/ts, go
  function_declaration = "Function",
  generator_function_declaration = "Function",
  method_definition = "Method",
  class_declaration = "Class",
  abstract_class_declaration = "Class",
  interface_declaration = "Interface",
  type_alias_declaration = "Interface",
  enum_declaration = "Enum",
  method_declaration = "Method",
  type_spec = "Class",
  -- java
  constructor_declaration = "Constructor",
  record_declaration = "Class",
  -- rust
  function_item = "Function",
  struct_item = "Struct",
  enum_item = "Enum",
  trait_item = "Interface",
  mod_item = "Module",
  impl_item = "Class",
  const_item = "Constant",
  static_item = "Variable",
}
-- A variable counts only at the top level of the file, below nothing but these nodes.
local variables =
  { assignment = true, variable_declarator = true, assignment_statement = true, const_spec = true, var_spec = true }
local top_level = {
  module = true,
  program = true,
  chunk = true,
  source_file = true,
  expression_statement = true,
  export_statement = true,
  lexical_declaration = true,
  variable_declaration = true,
  const_declaration = true,
  var_declaration = true,
  var_spec_list = true,
}

local function is_top_level(node)
  local p = node:parent()
  while p do
    if not top_level[p:type()] then
      return false
    end
    p = p:parent()
  end
  return true
end

--- Name and kind of the symbol a node declares, else nil.
local function declared(node, text)
  local type = node:type()
  local name
  if kinds[type] then
    name = node:field("name")[1] or node:field("type")[1] -- rust `impl Type`
  elseif variables[type] and is_top_level(node) then
    name = node:field("name")[1] or node:field("left")[1] or node:named_child(0)
    -- lua `x = 1`: the variable_list is a plain child
  elseif type == "section" then -- markdown
    local heading = node:named_child(0)
    if heading and heading:type():match("heading$") then
      local s = vim.treesitter.get_node_text(heading, text):match("^[#%s]*([^\n]*)")
      return s ~= "" and s or nil, "String"
    end
    return nil
  end
  if not name then
    return nil
  end
  local value = node:field("value")[1]
  if type == "assignment_statement" then -- lua `M.f = function() … end`
    local list = node:named_child(node:named_child_count() - 1)
    value = list and list:named_child(0)
  end
  local kind = kinds[type] or (value and value:type():match("function") and "Function") or "Variable"
  return (vim.treesitter.get_node_text(name, text):gsub("%s+", " ")), kind
end

--- Symbols touched by lines `first`..`last` (1-based) of `text`, outermost first; a symbol inside a listed one is left out.
---@return { name: string, kind: string }[]
function M.symbols(text, lang, first, last)
  if not lang or not pcall(vim.treesitter.language.add, lang) then
    return {}
  end
  local ok, parser = pcall(vim.treesitter.get_string_parser, text, lang)
  if not ok or not parser then
    return {}
  end
  local tree = parser:parse()[1]
  local lines = vim.split(text, "\n", { plain = true })
  local found, seen = {}, {}
  for row = first, math.min(last, #lines) do
    local col = (lines[row]:find("%S") or 0) - 1
    local node = col >= 0 and tree and tree:root():named_descendant_for_range(row - 1, col, row - 1, col) or nil
    local path, kind = {}, nil
    while node do
      -- a decorator, `export` or `local` stands outside the declaration it belongs to
      local inner = node:field("definition")[1] or node:field("declaration")[1]
      local outer = inner or node -- `local x = …`, `const x = …`: the name sits one level below the statement
      if
        not kinds[outer:type()]
        and (top_level[outer:type()] or outer:type() == "type_declaration")
        and outer:parent()
      then
        inner = outer:named_child(0) or inner
      end
      local name, k
      for _, n in ipairs({ node, inner }) do
        name, k = declared(n, text)
        if name then
          break
        end
      end
      if name and not (inner and path[1] == name) then
        table.insert(path, 1, name)
        kind = kind or k
      end
      if k == "String" then
        break -- markdown: the nearest heading is enough
      end
      node = node:parent()
    end
    local name = table.concat(path, ".")
    if name ~= "" and not seen[name] then
      seen[name] = true
      local inside = false
      for _, s in ipairs(found) do
        inside = inside or (#path > 1 and vim.startswith(name, s.name .. "."))
      end
      if not inside then
        found[#found + 1] = { name = name, kind = #path > 1 and kind == "Function" and "Method" or kind }
      end
    end
  end
  return found
end

---@return integer[][] list of { old_start, old_count, new_start, new_count }
local function diff(old, new)
  return vim.diff(old, new, { result_type = "indices", algorithm = "histogram" }) --[[@as integer[][] ]]
end

--- Line of the index -> line of the buffer, past the unstaged hunks above it.
local function to_buffer_line(line, unstaged)
  local shift = 0
  for _, u in ipairs(unstaged) do
    local os, oc, ns, nc = unpack(u)
    if line >= (oc == 0 and os + 1 or os + oc) then
      shift = shift + nc - oc
    elseif oc > 0 and line >= os then -- changed again since it was staged
      return math.max(ns, 1)
    end
  end
  return math.max(line + shift, 1)
end

--- Hunks between HEAD, the index and the buffer text.
---@param head string
---@param index string
---@param buffer string
---@param lang string? tree-sitter language
---@param tracked boolean
---@return hunks.Hunk[]
function M.compute(head, index, buffer, lang, tracked)
  local ret = {}
  local unstaged = diff(index, buffer)
  local function add(old, new, indices, state)
    local old_lines, new_lines = vim.split(old, "\n", { plain = true }), vim.split(new, "\n", { plain = true })
    for _, h in ipairs(indices) do
      local os, oc, ns, nc = unpack(h)
      -- a pure removal is named after what was removed, so look in the old text
      local text, lines, first, count = new, new_lines, ns, nc
      if nc == 0 then
        text, lines, first, count = old, old_lines, os, oc
      end
      local symbols = M.symbols(text, lang, first, first + count - 1)
      local title = symbols[1] and symbols[1].name
      for row = first, first + count - 1 do
        title = title or (lines[row] or ""):match("%S.*")
      end
      local lnum = math.max(ns, 1)
      lnum = state == "staged" and to_buffer_line(lnum, unstaged) or lnum
      ret[#ret + 1] = {
        state = state,
        lnum = lnum,
        end_lnum = lnum + math.max(nc, 1) - 1,
        added = nc,
        removed = oc,
        removed_lines = vim.list_slice(old_lines, os, os + oc - 1),
        title = title or "(blank lines)",
        more = math.max(#symbols - 1, 0),
        kind = symbols[1] and symbols[1].kind,
      }
    end
  end
  add(head, index, diff(head, index), "staged")
  add(index, buffer, unstaged, tracked and "unstaged" or "untracked")
  return ret
end

--- Hunks of a buffer, unsaved edits included. Calls `cb` with an empty list outside a git repository.
---@param buf integer
---@param cb fun(hunks: hunks.Hunk[])
function M.get(buf, cb)
  local name = vim.api.nvim_buf_get_name(buf)
  if name == "" or vim.bo[buf].buftype ~= "" then
    return cb({})
  end
  local file = vim.uv.fs_realpath(name) or name
  local dir, base = vim.fs.dirname(file), vim.fs.basename(file)
  if vim.fn.isdirectory(dir) == 0 then
    return cb({})
  end
  local cmds = {
    repo = { "rev-parse", "--is-inside-work-tree" },
    ignored = { "check-ignore", "-q", "--", base },
    head = { "show", "HEAD:./" .. base },
    index = { "show", ":./" .. base },
  }
  local out, left = {}, vim.tbl_count(cmds)
  for key, args in pairs(cmds) do
    vim.system(vim.list_extend({ "git", "-C", dir }, args), {}, function(r)
      out[key], left = r, left - 1
      if left > 0 then
        return
      end
      vim.schedule(function()
        local tracked = out.index.code == 0
        local skip = out.repo.code ~= 0 or vim.trim(out.repo.stdout or "") ~= "true"
        if skip or not vim.api.nvim_buf_is_loaded(buf) or (out.ignored.code == 0 and not tracked) then
          return cb({})
        end
        local function blob(res)
          local s = res.code == 0 and res.stdout or ""
          return vim.bo[buf].fileformat == "dos" and s:gsub("\r\n", "\n") or s
        end
        local text = table.concat(vim.api.nvim_buf_get_lines(buf, 0, -1, false), "\n")
        text = text ~= "" and vim.bo[buf].endofline and text .. "\n" or text
        cb(
          M.compute(
            blob(out.head),
            blob(out.index),
            text,
            vim.treesitter.language.get_lang(vim.bo[buf].filetype),
            tracked
          )
        )
      end)
    end)
  end
end

--- Toggle the list on the left: under Neo-tree when it is open, else in a column of its own.
function M.toggle()
  local win = { type = "split", relative = "editor", position = "left", size = 40 }
  for _, w in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
    local is_tree = vim.bo[vim.api.nvim_win_get_buf(w)].filetype == "neo-tree"
    if is_tree and vim.api.nvim_win_get_config(w).relative == "" then
      win = { type = "split", relative = "win", win = w, position = "bottom", size = 0.4 }
      break
    end
  end
  require("trouble").toggle({ mode = "hunks", win = win })
end

return M
