local function update(context,phase,arg)
    if phase == context.before or phase == context.inflight or phase == context.render then
        local message = context.messages[context.phase]
        local formatted = message:format(tostring(context.id))
        context.notify(formatted)
    elseif phase == context.closed then
        return
    end
    local state=context.state
    local partial
    if typeof(arg) == "function" then
        partial=arg(state or context.backup,context.props)
        if partial == nil then return end
    elseif typeof(arg)== "table" then
        partial=arg
    else
        context.notify("invalid updater")
    end
    local nextState
    if state ~= nil then
        nextState=context.merge(state,partial)
    else
        nextState=context.merge({},context.backup,partial)
    end
    if phase==context.init then
        local derived=context:derive(context.props,nextState)
        context.state=context.merge(nextState,derived)
    elseif phase==context.mounted or phase==context.updated or phase==context.reconcile then
        local derived=context:derive(context.props,nextState)
        context.pending=context.merge(nextState,derived)
    elseif phase==context.idle then
        context:apply(nextState)
    else
        local message=context.messages.default
        context.notify(message:format(tostring(context.id)))
    end
end
local function separate(context,phase)
    if phase == context.before then
        context.notify("diagnostic")
    elseif phase == context.inflight then
        context.notify("diagnostic")
    elseif phase == context.render then
        context.notify("diagnostic")
    elseif phase == context.closed then
        return
    end
    return context:after()
end
return update,separate
