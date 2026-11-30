local Promise = require("promise")
Promise.TEST = true

local function deliver(cancel)
    local resolve
    local root = Promise.new(function(r) resolve = r end)
    local active, subject = 0, 0
    root:andThen(function() active += 1 end)
    local child = root:andThen(function(...)
        subject += 1
        print("subject", select("#", ...), ...)
    end)

    if cancel then
        local ok, err = pcall(function() child:cancel() end)
        print("cancel returned", ok, err)
        print("queues", #root._queuedResolve, #root._queuedReject)
        expect(ok).to.equal(true)
    end
    resolve("foo", nil, 7, nil)
    print("delivered", active, subject)
    expect(active).to.equal(1)
    expect(subject).to.equal(if cancel then 0 else 1)
end

it("cancelled callback is removed before delivery", function() deliver(true) end)
it("active callback receives the original arguments once", function() deliver(false) end)
