-- Independent diagnostics; the original upstream specs remain unchanged.
return function(root, requireModule, emit, runtime)
    local Promise=requireModule(root.lib)
    local function check(who,fn,kind,argument,expected)
        local outcome=table.pack(pcall(function() fn(argument) end))
        assert(outcome.n==2 and outcome[1]==false and type(outcome[2])=="string")
        local index=string.find(outcome[2],expected,1,true)
        assert(index~=nil,outcome[2])
        emit("promise.aggregate.error",who,kind,outcome.n,outcome[1],string.sub(outcome[2],index))
    end
    for _,row in ipairs({{"all",Promise.all},{"race",Promise.race}}) do
        local name,fn=row[1],row[2]
        local prefix="Promise."..name
        local fakeList=Promise.new(function() end)
        check(name,fn,"upstream-nonarray",fakeList,"Non-promise value passed into "..prefix.." at index ")
        fakeList:cancel()
        check(name,fn,"non-promise-element",{Promise.resolve("sentinel"),false},"Non-promise value passed into "..prefix.." at index 2")
        check(name,fn,"non-table",false,"Please pass a list of promises to "..prefix)
    end
    runtime.drain()
    local ok,combined=Promise.all({Promise.resolve("first",nil,7,nil),Promise.resolve(false)}):await()
    assert(ok and #combined==2 and combined[1]=="first" and combined[2]==false)
    local winner=table.pack(Promise.race({Promise.resolve("winner",nil,7,nil)}):await())
    assert(winner.n==5 and winner[1]==true and winner[2]=="winner" and winner[3]==nil and winner[4]==7 and winner[5]==nil)
    emit("promise.aggregate.valid",ok,combined,winner)
end
