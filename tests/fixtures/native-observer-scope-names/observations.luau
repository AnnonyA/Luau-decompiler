local key = { type = "SpecialKey", kind = "ObserverExample", stage = "observer" }
function key.apply(_self, cleanup, callback, target)
    local signal = target.Signal
    table.insert(cleanup, signal:Connect(callback))
end
local unrelated = { type = "Other", kind = "ObserverExample", stage = "observer" }
function unrelated.apply(_self, list, callback, target)
    local signal = target.Signal
    table.insert(list, signal:Connect(callback))
end
return key,unrelated
