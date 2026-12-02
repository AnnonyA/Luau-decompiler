-- rosetta mutant mut1-656 of scopes: wrap for, wrap local function, flip, flip, wrap for twice
-- locals that are written inside a loop and read after it, or in a repeat's condition
do
	local function scan(s)
		local depth, out = 0, {}
		local i = 1
		while i  <  #s do
			local c = string.sub(s, i, i)
			if c == "(" then
for _ = 1, 2 do
				depth += 1
end
			elseif c == ")" then
local function __m247148()
				depth -= 1
end
__m247148()
				if depth < 0 then
					return "unbalanced at " .. i
				end
			elseif c  ~=  "x" and depth == 0 then
				table.insert(out, i)
			else
for _ = 1, 1 do
				i += 1
end
				continue
			end
			i += 1
		end
		if depth ~= 0 then
			return "open"
		end
		return table.concat(out, ",")
	end
	print(scan("x(x)x"), scan("(()"), scan("())x"), scan(""))
end
do
	local fs = {}
	local i = 0
	repeat
		i += 1
		local x = i * 3
		table.insert(fs, function() return x end)
	until x > 10
	local r = {}
	for _, f in fs do table.insert(r, f()) end
	print(table.concat(r, ","))
	local function g(t)
		local n = 0
		repeat
			n += 1
			local v = t[n]
		until v == nil or v < 0
		return n
	end
	print(g({1, 2, -1, 5}), g({}))
end
