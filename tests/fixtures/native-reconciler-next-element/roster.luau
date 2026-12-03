local createElement = require(script.Parent.createElement)
local createReconciler = require(script.Parent.createReconciler)
local createOtherReconciler = require(script.Parent.createOtherReconciler)
local function positive(renderer, component, first, second)
    local reconciler = createReconciler(renderer)
    local prior = createElement(component, first)
    local node = reconciler.mountVirtualNode(prior, nil, "Entry")
    local replacement = createElement(component, second)
    return reconciler.updateVirtualNode(node, replacement)
end
local function negative(renderer, component, first, second)
    local reconciler = createReconciler(renderer)
    local another = createOtherReconciler(renderer)
    local prior = createElement(component, first)
    local node = reconciler.mountVirtualNode(prior, nil, "Other")
    local replacement = createElement(component, second)
    return another.updateVirtualNode(node, replacement)
end
return positive, negative
