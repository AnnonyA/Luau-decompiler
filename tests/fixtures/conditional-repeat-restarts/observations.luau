local function scan(start)
    local log = {}
    local readers = {}
    local n = start
    local function mark(tag, value)
        table.insert(log, tag)
        return value
    end
    repeat
        n += 1
        local value = n
        local function read(delta)
            value += delta
            return value
        end
        table.insert(readers, read)
        local accept = n > 1
        for divisor = mark("from", 2), mark("to", n - 1) do
            if n % divisor == 0 then
                accept = false
                mark("break", read(10))
                break
            end
        end
    until accept
    return table.concat(log, ","), readers, nil, n, nil
end

local results = table.pack(scan(7))
local readers = results[2]
print(results.n, results[1], results[3], results[4], results[5])
print(readers[1](1), readers[2](2), readers[1](3), readers[#readers](0))
