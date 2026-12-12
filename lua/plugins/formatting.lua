-- Markdown: prettier wraps prose at 120 columns (proseWrap "always", printWidth 120), unless the project has its own prettier config
-- (.prettierrc*, prettier.config.*, or a "prettier" key in package.json; .editorconfig does not count).
-- A CLI flag would override the project config, so the flags are only added when no config is found.
local has_config = {} -- per file; restart nvim after adding a .prettierrc to a project

local function project_has_prettier_config(file)
  if has_config[file] == nil then
    vim.fn.system({ "prettier", "--find-config-path", file })
    has_config[file] = vim.v.shell_error == 0
  end
  return has_config[file]
end

return {
  {
    "stevearc/conform.nvim",
    opts = {
      -- yaml, json, ts, js go to prettier through the LazyVim prettier extra (lua/config/lazy.lua)
      formatters_by_ft = { sql = { "sql_formatter" } },
      formatters = {
        -- dialect from the path, as before: */postgres* → postgresql, */sqlserver* → tsql, else the default (sql)
        sql_formatter = {
          prepend_args = function(_, ctx)
            if ctx.filename:match("postgres") then
              return { "--language", "postgresql" }
            elseif ctx.filename:match("sqlserver") then
              return { "--language", "tsql" }
            end
            return {}
          end,
        },
        prettier = {
          prepend_args = function(_, ctx)
            local ft = vim.bo[ctx.buf].filetype
            if (ft == "markdown" or ft == "markdown.mdx") and not project_has_prettier_config(ctx.filename) then
              return { "--prose-wrap", "always", "--print-width", "120" }
            end
            return {}
          end,
        },
      },
    },
  },
}
