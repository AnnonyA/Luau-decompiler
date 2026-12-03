local function select(x,a,b,c)
    if x == false then return a elseif x then return b else return c end
end
return select
