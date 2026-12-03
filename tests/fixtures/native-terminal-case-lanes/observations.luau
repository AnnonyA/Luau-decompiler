local function update(node, phase, value, phases)
    if phase == phases.Init then
        local partial = node:derive(value)
        node.value = node:combine(value, partial)
    elseif phase == phases.Mount or phase == phases.Update or phase == phases.Reconcile then
        local partial = node:derive(value)
        node.pending = node:combine(value, partial)
    elseif phase == phases.Idle then
        node:apply(value)
    else
        node:reject(value)
    end
end

local function authored(node, phase, value, phases)
    if phase == phases.Init then
        node.value = value
    elseif phase == phases.Mount then
        local partial = node:derive(value)
        node.pending = node:combine(value, partial)
    elseif phase == phases.Update then
        local partial = node:derive(value)
        node.pending = node:combine(value, partial)
    else
        node:reject(value)
    end
end
return update, authored
