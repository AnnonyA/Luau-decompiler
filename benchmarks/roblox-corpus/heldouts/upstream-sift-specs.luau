return function(root, requireModule, emit)
    local assertions, passing, failures = 0, 0, {}
    for _, name in ipairs(suiteNames) do
        local module = root
        for word in string.gmatch(name, "[^/]+") do
            module = assert(module[word], name)
        end
        local spec = requireModule(module)
        assert(type(spec) == "function", name)
        local active
        local function primitive(value)
            local t=type(value)
            if t=="number" or t=="string" or t=="boolean" or t=="nil" then return value end
            return "<"..typeof(value)..">"
        end
        local function expect(actual)
            local function matcher(invert)
                local function check(kind, hit, expected)
                    assert(active ~= nil, "assertion outside a test: "..name)
                    assertions+=1
                    local accepted=hit~=invert
                    emit("sift.spec.assertion",name,active,kind,invert,accepted,primitive(actual),primitive(expected))
                    if not accepted then error("failed "..kind,0) end
                end
                local opts={}
                opts.to=opts
                opts.be=opts
                opts.equal=function(expected) check("equal",actual==expected,expected) end
                opts.a=function(expected) check("type",typeof(actual)==expected,expected) end
                opts.ok=function() check("ok",not not actual,nil) end
                opts.throw=function() check("throw",not pcall(actual),nil) end
                return setmetatable(opts,{__index=function(_,key)
                    assert(key=="never","unsupported Sift matcher: "..key)
                    return matcher(not invert)
                end})
            end
            return matcher(false)
        end
        local function it(label,callback)
            active=label
            local ok,why=pcall(callback)
            active=nil
            emit("sift.spec.case",name,label,ok)
            if ok then passing+=1 else table.insert(failures,name.."/"..label..": "..tostring(why)) end
        end
        setfenv(spec,setmetatable({it=it,expect=expect},{__index=getfenv(spec)}))
        spec()
    end
    emit("sift.spec.summary",#suiteNames,passing,#failures,assertions)
    assert(#failures==0,table.concat(failures,"\n"))
end
