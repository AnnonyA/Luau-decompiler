return function(value, build)
    local product
    do
        product = { item = build(value, function() return product end) }
        product.__index = product
        function product:get()
            return self.item, nil, product, nil
        end
    end
    return product, nil, product:get()
end
