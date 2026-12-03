return function(root, require, emit)
    local compare = require(root.src.Utility.isSimilar)
    local plain = {}
    local frozenLeft, frozenRight = table.freeze({}), table.freeze({})
    local exact, different, erroring = {}, {}, {}
    local trace, fail = {}, false
    local mt = {__eq = function(a, b)
        table.insert(trace, a.label .. ":" .. b.label)
        if fail then error(exact, 0) end
        return a.key == b.key
    end}
    local a = setmetatable({label="a",key=1},mt)
    local b = setmetatable({label="b",key=1},mt)
    local c = setmetatable({label="c",key=2},mt)
    emit("scalar",compare(0,-0),compare(0/0,0/0),compare(0/0,0),compare("a","a"),compare(false,nil))
    emit("plain",compare(plain,plain),compare({},{}),compare({},false), compare(plain,frozenLeft))
    emit("frozen",compare(frozenLeft,frozenLeft),compare(frozenLeft,frozenRight),compare(frozenLeft,a))
    emit("metatable",compare(a,b),compare(a,c),compare(b,a),compare(a,a),table.concat(trace,","))
    fail = true
    local ok, err = pcall(compare,a,b)
    emit("error-identity",ok,err==exact,err==different)
    local r = table.pack(compare(erroring,erroring))
    emit("arity",r.n,r[1],table.concat(trace,","))
end
