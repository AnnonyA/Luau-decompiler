local original = require("./original")
local rebuilt = require("./rebuilt")
local function run(subject, a, b)
    local events = {}
    local function emit(event) events[#events+1] = event end
    setfenv(subject, setmetatable({}, {__index = function(_, key)
        assert(key == "consume")
        emit("consumer lookup")
        return function(value, ...)
            assert(select("#", ...) == 0)
            emit("consume:" .. tostring(value))
        end
    end}))
    subject(function() emit("first"); return a end,
        function() emit("second"); return b end,
        function() emit("produce"); return nil, 7 end)
    return table.concat(events, ",")
end
for _, data in {{0,1,"first,consumer lookup,consume:true"},
                 {1,0,"first,second,consumer lookup,consume:false"},
                 {1,1,"first,second,produce,consumer lookup,consume:nil"}} do
    local before = run(original,data[1],data[2])
    local after = run(rebuilt,data[1],data[2])
    assert(before == data[3], before)
    assert(after == before, after)
    print(after)
end
