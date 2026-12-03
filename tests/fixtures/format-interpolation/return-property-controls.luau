local log = {}
replace_format(function(text, ...)
    table.insert(log, "format:" .. text)
    local parts=table.pack(...)
    print("format",text,parts.n,parts[1],parts[2],parts[3])
    return nil, "extra", nil, 17
end)
local instance=setmetatable({},{
    __index=function(_,key)
        table.insert(log,"get:"..key)
        if key=="Text" then return "prop" end
        return function()
            table.insert(log,"produce")
            return "method",nil,"second"
        end
    end
})
local function fixed(object, ...)
    return `property={object.Text} method={object:produce()}`
end
local function openFormat(object, ...)
    return ("property=%* method=%*"):format(object.Text, object:produce())
end
local function constant(object, ...)
    local literal="foldable"
    return (("value=%*"):format(literal))
end
local a=table.pack(fixed(instance))
local b=table.pack(openFormat(instance))
local c=table.pack(constant(instance))
assert(a.n==1 and a[1]==nil)
assert(b.n==4 and b[1]==nil and b[2]=="extra" and b[4]==17)
assert(c.n==1 and c[1]==nil)
print("outputs",a.n,b.n,c.n,table.concat(log,","))
