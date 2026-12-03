return function(root, requireModule, emit)
    local assertions, passing, skipped, failures = 0, 0, 0, {}
    for _, name in ipairs(suiteNames) do
        local module = root
        for word in string.gmatch(name, "[^/]+") do
            module = assert(module[word], name)
        end
        local spec = requireModule(module)
        assert(type(spec) == "function", name)
        local active, path = nil, {}
        local hooks={{before={},after={}}}
        local function beforeEach(fn) table.insert(hooks[#hooks].before, fn) end
        local function afterEach(fn) table.insert(hooks[#hooks].after, fn) end
        local function describe(label, callback)
            table.insert(path,label)
            table.insert(hooks,{before={},after={}})
            callback()
            table.remove(hooks)
            table.remove(path)
        end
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
                    emit("roact.spec.assertion",name,active,kind,invert,accepted,primitive(actual),primitive(expected))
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
                    assert(key=="never","unsupported Roact matcher: "..key)
                    return matcher(not invert)
                end})
            end
            return matcher(false)
        end
        local function it(label,callback)
            active=table.concat(path," / ").." / "..label
            local ok,why=pcall(function()
                for _,level in ipairs(hooks) do for _,fn in ipairs(level.before) do fn() end end
                callback()
            end)
            for i=#hooks,1,-1 do
                for _,fn in ipairs(hooks[i].after) do
                    local clean,err=pcall(fn)
                    if not clean and ok then ok,why=false,err end
                end
            end
            emit("roact.spec.case",name,active,ok)
            active=nil
            if ok then passing+=1 else table.insert(failures,name.."/"..label..": "..tostring(why)) end
        end
        local function itSKIP(label)
            skipped+=1
            emit("roact.spec.skipped",name,table.concat(path," / "),label)
        end
        setfenv(spec,setmetatable({it=it,itSKIP=itSKIP,expect=expect,describe=describe,beforeEach=beforeEach,afterEach=afterEach},{__index=getfenv(spec)}))
        spec()
    end
    emit("roact.spec.summary",#suiteNames,passing,#failures,assertions,skipped)
    assert(#failures==0,table.concat(failures,"\n"))
end
