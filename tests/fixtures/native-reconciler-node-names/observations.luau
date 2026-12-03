local createReconciler = require(script.Parent.createReconciler)
local createInstrument = require(script.Parent.createInstrument)

local function positive(renderer, element, parent)
    local reconciler = createReconciler(renderer)
    local witness = reconciler.mountVirtualNode(element, parent, "Entry")
    return witness.context, witness
end

local function negative(renderer, element, parent)
    local instrument = createInstrument(renderer)
    local witness = instrument.mountVirtualNode(element, parent, "Entry")
    return witness.context, witness
end
return positive, negative
