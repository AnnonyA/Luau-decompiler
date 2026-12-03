return function(root, require, emit, ctx)
    local assertions, ran, selected = {}, {}, {
        ["should error if indexing nil value"] = true,
        ["should instantiate with a callback"] = true,
        ["should invoke the given callback with resolve and reject"] = true,
        ["should resolve promises on resolve()"] = true,
        ["should reject promises on reject()"] = true,
        ["should work with C functions"] = true,
        ["should have a nice tostring"] = true,
    }
    local current = ""
    local function checked(ok, kind)
        assert(ok, current .. ": " .. kind)
        assertions[current] = (assertions[current] or 0) + 1
    end
    ctx.fixtureGlobals.expect = function(value)
        return {to = {
            equal = function(expected) checked(value == expected, "equal") end,
            throw = function() local ok = pcall(value); checked(not ok, "throw") end,
            never = {throw = function() local ok = pcall(value); checked(ok, "never throw") end},
            be = {
                ok = function() checked(value ~= nil and value ~= false, "truthy") end,
                a = function(tag) checked(type(value) == tag, "type") end,
            },
        }}
    end
    ctx.fixtureGlobals.describe = function(name, body)
        if name == "Promise.Status" or name == "Promise.new" then body() end
    end
    ctx.fixtureGlobals.itSKIP = function() end
    ctx.fixtureGlobals.it = function(name, body)
        if not selected[name] then return end
        current = name
        body()
        assert(assertions[name] and assertions[name] > 0)
        table.insert(ran, name)
    end
    require(root.lib["init.spec"])()
    assert(#ran == 7, "some original Promise assertions did not run")
    for _, label in ran do emit("upstream.promise.spec", label, assertions[label]) end
end
