local function register(weak, create, setup)
	local value = create()
	weak.value = value
	if setup then setup(value) end
end

local function run(create, setup)
	local weak = setmetatable({}, { __mode = "v" })
	register(weak, create, setup)
	collectgarbage("collect")
	print(weak.value == nil)
end

local escaped
local function setup(value)
	print(type(value))
end
assert(pcall(run, function() return {} end, setup))
assert(pcall(run, function() return {} end, function(value)
	escaped = function() return value end
end))
print(type(escaped()))
