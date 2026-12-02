return function(root, require, emit, _runtime)
    -- Pure library behavior; not a Studio renderer or engine event test.
    local Binding = require(root.src.Binding)
    local a, setA = Binding.create(2)
    local b, setB = Binding.create(3)
    local mapped = a:map(function(x) return x * 2 end)
    local joined = Binding.join({a = mapped, b = b})
    local values = {}
    local disconnect = Binding.subscribe(mapped, function(v) table.insert(values, v) end)
    assert(mapped:getValue() == 4 and joined:getValue().b == 3)
    setA(7)
    setB(-5)
    assert(mapped:getValue() == 14 and joined:getValue().a == 14 and joined:getValue().b == -5)
    disconnect()
    setA(11)
    assert(#values == 1 and values[1] == 14 and mapped:getValue() == 22)
    emit("binding", values, joined:getValue())
    local createElement = require(root.src.createElement)
    local createFragment = require(root.src.createFragment)
    local oneChild = require(root.src.oneChild)
    local element = createElement("Frame", {Name="Child"})
    local fragment = createFragment({first = element})
    assert(oneChild({element}) == element)
    assert(oneChild({}) == nil)
    assert(fragment ~= element)
    emit("elements", element.component, element.props.Name, oneChild({element}) == element)

    local noopRenderer = require(root.src.NoopRenderer)
    local createReconciler = require(root.src.createReconciler)
    local Component = require(root.src.Component)
    local reconciler = createReconciler(noopRenderer)
    local Counter = Component:extend("Counter")
    local lifecycle = {}
    local instance
    local function record(phase, value)
        table.insert(lifecycle, phase .. ":" .. tostring(value))
    end
    function Counter:init(props)
        self.state = {count = props.start}
        instance = self
        record("init", self.state.count)
    end
    function Counter:render()
        record("render", self.state.count * self.props.factor)
        return createElement("Frame")
    end
    function Counter:didMount()
        record("mount", self.state.count)
    end
    function Counter:didUpdate(_, previous)
        record("updated", previous.count)
    end
    function Counter:willUnmount()
        record("unmount", self.state.count)
    end
    local tree = reconciler.mountVirtualTree(createElement(Counter, {start = 2, factor = 3}))
    instance:setState(function(state, props)
        record("state-callback", props.factor)
        return {count = state.count + 3}
    end)
    instance:setState(function()
        record("state-rejected", 0)
        return nil
    end)
    assert(instance.state.count == 5)
    instance:setState({count = 7})
    assert(instance.state.count == 7)
    local accepted, diagnostic = pcall(instance.setState, instance, 12)
    assert(not accepted and string.find(tostring(diagnostic), "expected function or table", 1, true))
    emit("component-reject-state", accepted, instance.state.count)
    reconciler.updateVirtualTree(tree, createElement(Counter, {start = 999, factor = 2}))
    reconciler.unmountVirtualTree(tree)
    assert(table.concat(lifecycle, ",") == "init:2,render:6,mount:2,state-callback:3,render:15,updated:2,state-rejected:0,render:21,updated:5,render:14,updated:7,unmount:7")
    emit("component-lifecycle", lifecycle)
end
