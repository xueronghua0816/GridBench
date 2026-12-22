function p = gb_decide(obs)
% Replace the decision logic with your own strategy.
% p = [B18, B25, B33] in AC-side MW, positive for charging.
t = obs.t;
price = obs.price_cny_mwh;
buy = t >= 24 && t < 96 && price < 460 && obs.load_factor < 0.73;
sell = t >= 120 && (price >= 870 || t >= 234);
p = zeros(1,3);
if buy
    p(obs.soc_pct < 80) = 0.12/0.95;
elseif sell
    p(obs.soc_pct > 50) = -0.12*0.95;
end
end

