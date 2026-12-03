return function(root, require, emit, ctx)
    local cases, path, skipped = {}, {}, {}
    ctx.fixtureGlobals.describe = function(name, body)
        table.insert(path, name)
        body()
        table.remove(path)
    end
    local function qualified(name)
        return table.concat(path, "/") .. "/" .. name
    end
    ctx.fixtureGlobals.itSKIP = function(name)
        table.insert(skipped, qualified(name))
    end
    ctx.fixtureGlobals.it = function(name, body)
        table.insert(cases, {qualified(name), body})
    end
    local assertions = 0
    local function check(ok, label)
        assertions += 1
        assert(ok, "expectation:" .. label)
    end
    ctx.fixtureGlobals.expect = function(value)
        local function match(negated)
            local function test(ok, label)
                check(ok ~= negated, (if negated then "not " else "") .. label)
            end
            return {
                equal = function(expected) test(value == expected, "equal") end,
                throw = function() local ok = pcall(value); test(not ok, "throw") end,
                be = {
                    ok = function() test(not not value, "truthy") end,
                    a = function(tag) test(type(value) == tag, "type " .. tag) end,
                },
            }
        end
        local yes, no = match(false), match(true)
        yes.never = no
        return {to = yes, never = {to = no}}
    end
    -- Override Instance only in this independent heldout, not inside the
    -- scored harness. Native Luau performs coroutine suspend/resume.
    ctx.fixtureGlobals.Instance = {new = function(class)
        assert(class == "BindableEvent")
        local event = ctx.signal()
        local waiting = {}
        function event:Wait()
            table.insert(waiting, coroutine.running())
            return coroutine.yield()
        end
        return {Event=event, Fire=function(_, ...)
            local suspended = waiting
            waiting = {}
            event:Fire(...)
            for _, thread in suspended do
                if coroutine.status(thread) == "suspended" then
                    ctx.task.spawn(thread, ...)
                end
            end
        end}
    end}
    require(root.lib["init.spec"])()
    local states, sum = {}, 0
    for i, case in cases do
        do
            assertions = 0
            local status = "pending"
            local ok, errorValue = pcall(function()
                ctx.task.spawn(function()
                    local ran, err = pcall(case[2])
                    if ran then status = "passed" else
                        status = "failed"
                        emit("diagnostic.failure", i, case[1], tostring(err))
                    end
                end)
                ctx.drain()
            end)
            if not ok then
                status = "host-error"
                emit("diagnostic.failure", i, case[1], tostring(errorValue))
            end
            sum += assertions
            states[status] = (states[status] or 0) + 1
            emit("upstream.promise.complete", i, case[1], status, assertions)
        end
    end
    emit("upstream.promise.summary", #cases, #skipped, states, sum)
end
