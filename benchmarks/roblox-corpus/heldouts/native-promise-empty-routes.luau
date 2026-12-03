return function(root, requireModule, emit, runtime)
    local Promise = requireModule(root.lib)
    local ready = Promise.resolve(19)
    local old = Promise.resolve
    local sites, calls = {}, {}
    Promise.resolve = function(value,...)
        table.insert(sites,debug.info(2,"l"))
        table.insert(calls,{type(value),select("#",...), if type(value)=="table" then #value else -1})
        return old(value,...)
    end
    local first = Promise._all("empty",{},nil)
    local second = Promise._all("zero",{ready},0)
    local values = {}
    first:andThen(function(value) values[1]=value end)
    second:andThen(function(value) values[2]=value end)
    runtime.drain()
    assert(#sites==2 and values[1]~=values[2] and #values[1]==0 and #values[2]==0)
    Promise.resolve = old
    local normal
    Promise._all("normal",{ready},1):andThen(function(value) normal=value[1] end)
    runtime.drain()
    assert(normal==19)
    assert(sites[1]==sites[2], "Promise empty resolution call site diverged")
    emit("promise.empty-route-site",sites[1]==sites[2],calls,normal)
end
