-- Run the pinned upstream Rodux specs on Luau CLI. This small adapter
-- implements only the TestEZ matchers used by these particular specs.
return function(root, requireModule, emit)
	local suiteNames = {
		"init", "Store", "Signal", "NoYield", "combineReducers",
		"createReducer", "makeActionCreator", "loggerMiddleware", "thunkMiddleware",
	}
	local passing, assertions, failures = 0, 0, {}
	for _, name in ipairs(suiteNames) do
		local module = assert(root.src[name .. ".spec"], "Missing Rodux spec: " .. name)
		local spec = requireModule(module)
		local path, activeTest = {}, nil
		local function expect(actual)
			local function matcher(negated)
				local chain = {}
				chain.to = chain
				chain.be = chain
				local function check(kind, valid)
					local accepted = valid ~= negated
					assertions += 1
					emit("upstream.assertion", name, table.concat(path, " / "), activeTest, kind, negated, accepted)
					assert(accepted, "Rodux upstream " .. kind .. " assertion failed")
				end
				chain.equal = function(expected) check("equal", actual == expected) end
				chain.ok = function() check("ok", not not actual) end
				chain.a = function(kind) check("a", typeof(actual) == kind) end
				chain.throw = function()
					local ok = pcall(actual)
					check("throw", not ok)
				end
				return setmetatable(chain, {
					__index = function(_, key)
						assert(key == "never", "Unsupported Rodux matcher: " .. tostring(key))
						return matcher(not negated)
					end,
				})
			end
			return matcher(false)
		end
		local function describe(label, callback)
			table.insert(path, label)
			callback()
			table.remove(path)
		end
		local function it(label, callback)
			activeTest = label
			local ok, reason = pcall(callback)
			activeTest = nil
			local topic = table.concat(path, " / ")
			emit("upstream.spec", name, topic, label, ok)
			if ok then
				passing += 1
			else
				local detail = if type(reason) == "string" then reason else "<" .. typeof(reason) .. ">"
				table.insert(failures, name .. ": " .. topic .. " / " .. label .. ": " .. detail)
			end
		end
		setfenv(spec, setmetatable({
			describe = describe,
			it = it,
			expect = expect,
			wait = function() return coroutine.yield() end,
		}, { __index = getfenv(spec) }))
		spec()
	end
	emit("upstream.summary", passing, #failures, assertions)
	assert(#failures == 0, table.concat(failures, "\n"))
end
