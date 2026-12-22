function gb_plan(dayCount, outputFile)
% MATLAB 均以 MW 为单位，动作顺序为 B18、B25、B33，正充负放。
% 本示例输出给定计划，平台将独立校验每一步并重算账单。
if nargin < 1, dayCount = 1; end
if nargin < 2, outputFile = 'matlab_plan.csv'; end

assert(~isfile(outputFile), 'Set another output path to preserve the original file.');
folder = fileparts(mfilename('fullpath'));
suite = jsondecode(fileread(fullfile(folder, 'suite.json')));
assert(ismember(dayCount,[1 numel(suite.days)]), 'Use 1 or the full number of days.');
A = zeros(dayCount * 288, 5);
for j = 1:dayCount
    day = suite.days(j);
    q = [250,250,250];
    for t = 0:287
        obs = struct('t', t, 'load_factor', day.series(t+1,1), ...
            'pv_mw', day.series(t+1,2), 'price_cny_mwh', day.series(t+1,3), ...
            'soc_pct', q/5);
        p = gb_decide(obs);
        assert(isnumeric(p) && isequal(size(p),[1 3]) && isreal(p) && all(isfinite(p)), ...
            'Expected 1 x 3 finite MW values.');
        delta = (max(p,0)*0.95 + min(p,0)/0.95)/0.024;
        assert(max(abs(delta-round(delta))) <= 1e-5, 'Power is off the discrete SOC grid.');
        q = q + round(delta);
        A((j-1)*288 + t+1,:) = [day.day, t, p];
    end
end
fid = fopen(outputFile,'w');
assert(fid ~= -1, 'Cannot create output file.');
cleanup = onCleanup(@()fclose(fid));
fprintf(fid,'day,t,B18,B25,B33\n');
fprintf(fid,'%d,%d,%.15g,%.15g,%.15g\n', A.');
fprintf('Saved %d steps to %s\n',size(A,1),outputFile);
end

